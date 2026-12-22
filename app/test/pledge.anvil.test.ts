// What a project does with its own collection, and how its holders sell into the bid, against a real
// local chain: the steps of the Pledge page in order, with a collection nobody has set up before.
// Needs what anvil.test.ts needs, and `forge build` for the collection that restricts transfers.
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAddress, parseEther, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { buybackEngineAbi, erc721Abi, floorPledgeFactoryAbi, testCollectionAbi } from "../src/generated/abis";
import {
  acceptPledgeCall,
  approveCall,
  configureBidCall,
  createPledgeCall,
  depositCall,
  flushPledgeCall,
  lockPledgeCall,
  mintTestTilesCall,
  sellBySendingCall,
  sellCall,
  setPledgeCall,
  transferPledgeCall,
  withdrawPledgeCall,
} from "../src/lib/calls";
import { readActivity, readChainTime, readFloorBid, readHoldings, readOwnedTokens, readPledges, readSale, readTestMint } from "../src/lib/reads";
import { bidReachesBaseAt } from "../src/viz/curves";
import { client, DAY, deployment, gained, raw, ready, revertOf, send, timeOf, warpTo } from "./anvilHarness";

if (!ready) console.warn("SKIPPED: needs anvil on 127.0.0.1:8545 with Deploy.s.sol and SeedLocal.s.sol run, and `npm run sync`.");

const ETH = parseEther("1");
/** Compiled by `forge build`: the test collection the seed deploys, and one that enforces royalties. */
const artifact = (name: string) => {
  const path = new URL(`../../out/${name}.sol/${name}.json`, import.meta.url);
  if (!existsSync(path)) throw new Error(`${name} is not compiled: run \`forge build\` first`);
  return JSON.parse(readFileSync(path, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
};

describe.skipIf(!ready)("a project pledges its royalties, and holders sell into the bid", () => {
  const d = (deployment ?? {}) as NonNullable<typeof deployment>;
  let owner: Address, project: Address, holder: Address, stranger: Address, multisig: Address;
  let start: Hex;
  let collection: Address;
  let pledge: Address;

  async function deploy(name: string, admin: Address): Promise<Address> {
    const { abi, bytecode } = artifact(name);
    const hash = await client.deployContract({ abi, bytecode: bytecode.object, args: [admin], account: admin });
    return getAddress((await client.waitForTransactionReceipt({ hash })).contractAddress!);
  }
  const ownerOf = (nft: Address, id: bigint) => client.readContract({ address: nft, abi: erc721Abi, functionName: "ownerOf", args: [id] });
  const balanceOf = (who: Address) => client.getBalance({ address: who });
  const pay = async (to: Address, value: bigint) => client.waitForTransactionReceipt({ hash: await client.sendTransaction({ account: stranger, to, value }) });
  const minePledge = async (user = project) => (await readPledges(client, d, collection, user)).pledges.find((p) => p.address === pledge)!;

  beforeAll(async () => {
    [owner, , , , project, holder, stranger, multisig] = await client.getAddresses();
    start = await client.snapshot();
    // a collection the protocol has never heard of, by a project that is nobody special to it
    collection = await deploy("TestCollection", project);
  });
  afterAll(async () => {
    await client.revert({ id: start });
  });

  it("step 1: the owner of the NFT contract opens the bid, and nobody else can", async () => {
    const seen = await readPledges(client, d, collection, project);
    expect(seen).toEqual({ pledges: [], count: 0, collectionOwner: project, royalty: undefined, userIsSteward: true });
    expect((await readPledges(client, d, collection, stranger)).userIsSteward).toBe(false);
    expect((await readPledges(client, d, collection)).userIsSteward).toBe(false);

    const terms = { basePrice: ETH, maxPrice: 2n * ETH, growthBpsPerDay: 1_000, stepDownBps: 1_500 };
    expect(await revertOf(stranger, configureBidCall(d, collection, terms))).toMatchObject({ name: "NotSteward" });
    const opened = await timeOf(await send(project, configureBidCall(d, collection, terms)));
    // open, starting from almost nothing, and with no money of its own yet
    expect(await readFloorBid(client, d, collection)).toMatchObject({ ...terms, active: true, onHold: false, fromPrice: parseEther("0.0001"), lastReset: opened, budget: 0n, currentBid: 0n, isFillable: false });
  });

  it("step 2: a pledge of half, listed as the project's own; a stranger's is a supporter's", async () => {
    await send(project, createPledgeCall(d, collection, 5_000, 0));
    await send(stranger, createPledgeCall(d, collection, 10_000, 0));
    const { pledges, count } = await readPledges(client, d, collection, project);
    expect(count).toBe(2);
    pledge = pledges[0].address;
    expect(pledges[0]).toEqual({
      address: pledge,
      collection,
      project,
      pendingProject: undefined,
      bps: 5_000,
      next: undefined,
      lockedUntil: 0,
      waiting: { toFloor: 0n, toProject: 0n },
      owedToProject: 0n,
      totalToFloor: 0n,
      totalToProject: 0n,
      byOwner: true,
      receivesRoyalty: false,
    });
    expect(pledges[1]).toMatchObject({ project: stranger, bps: 10_000, byOwner: false });
    expect((await readActivity(client, d, collection))[0]).toMatchObject({ route: "/pledge", module: "Pledge", text: "New pledge: 100% of what it receives goes to the floor" });
    for (const [share, until] of [[0, 0], [10_001, 0]]) expect((await revertOf(project, createPledgeCall(d, collection, share, until))).name).toBe("InvalidPledge");
  });

  it("step 3: it becomes the payout address, and the page can tell", async () => {
    await send(project, raw(collection, testCollectionAbi, "setRoyalty", [pledge, 500n]));
    const seen = await readPledges(client, d, collection, project);
    expect(seen.royalty).toEqual({ receiver: pledge, bps: 500 });
    expect(seen.pledges[0]).toMatchObject({ address: pledge, receivesRoyalty: true, byOwner: true });
  });

  it("a royalty arrives, anybody splits it, and the bid starts to climb", async () => {
    await pay(pledge, parseEther("0.4"));
    expect((await minePledge()).waiting).toEqual({ toFloor: parseEther("0.2"), toProject: parseEther("0.2") });
    const before = await balanceOf(project);
    const split = await timeOf(await send(stranger, flushPledgeCall(pledge)));
    expect((await balanceOf(project)) - before).toBe(parseEther("0.2"));
    expect(await minePledge()).toMatchObject({ waiting: { toFloor: 0n, toProject: 0n }, totalToFloor: parseEther("0.2"), totalToProject: parseEther("0.2") });
    // money is not a bid at once: it starts from almost nothing and doubles every six hours
    const bid = await readFloorBid(client, d, collection);
    expect(bid).toMatchObject({ budget: parseEther("0.2"), fromPrice: parseEther("0.0001"), currentBid: parseEther("0.0001"), lastReset: split, isFillable: true });
    expect((await readActivity(client, d, collection))[0]).toMatchObject({ route: "/pledge", module: "Pledge" });
  });

  it("a holder sells by sending the token: one transaction, no approval, paid what the bid was", async () => {
    expect(await readTestMint(client, collection, holder)).toEqual({ left: 10, perMint: 5 });
    await send(holder, mintTestTilesCall(collection, 3));
    expect(await readTestMint(client, collection, holder)).toEqual({ left: 7, perMint: 5 });
    expect(await readOwnedTokens(client, collection, holder)).toEqual([1n, 2n, 3n]);
    // a day and a half after the money came: six doublings
    const { lastReset } = await readFloorBid(client, d, collection);
    await warpTo(lastReset + 36 * 3_600);
    const { currentBid } = await readFloorBid(client, d, collection);
    expect(currentBid).toBe(parseEther("0.0064"));

    expect(await readSale(client, d, collection, holder, 1n)).toEqual({ owned: true, approved: false, route: "send" });
    expect(await readSale(client, d, collection, stranger, 1n)).toEqual({ owned: false, approved: false, route: "send" });
    // the lowest price travels with the token: asking for more than the bid sends it nowhere
    expect(await revertOf(holder, sellBySendingCall(d, collection, holder, 1n, 2n * currentBid))).toMatchObject({ name: "BidBelowMinimum" });
    const before = await balanceOf(holder);
    const receipt = await send(holder, sellBySendingCall(d, collection, holder, 1n, currentBid));
    const paid = await gained(holder, before, receipt);
    expect(paid).toBeGreaterThanOrEqual(currentBid);
    expect(paid).toBeLessThan((currentBid * 101n) / 100n);
    expect(await ownerOf(collection, 1n)).toBe(d.vault);
    expect(await readOwnedTokens(client, collection, holder)).toHaveLength(2);
    expect((await readHoldings(client, d)).holdings[0]).toMatchObject({ collection, tokenId: 1n, purchasePrice: paid });
    // it climbs on from one 15% step below
    expect(await readFloorBid(client, d, collection)).toMatchObject({ budget: parseEther("0.2") - paid, fromPrice: (paid * 8_500n) / 10_000n });
  });

  it("selling is offered whether or not the bid would buy at this moment, and a sale without a bid says why it fails", async () => {
    const inner = await client.snapshot();
    // 2 more doublings than the money covers: the bid is all of the budget, and one sale takes it
    const bid = await readFloorBid(client, d, collection);
    await warpTo(bidReachesBaseAt(bid));
    await send(holder, sellBySendingCall(d, collection, holder, 2n, 0n));
    expect(await readFloorBid(client, d, collection)).toMatchObject({ budget: 0n, isFillable: false });
    expect(await readSale(client, d, collection, holder, 3n)).toMatchObject({ owned: true, route: "send" });
    expect(await revertOf(holder, sellBySendingCall(d, collection, holder, 3n, 0n))).toMatchObject({ name: "NothingToBid" });
    await client.revert({ id: inner });
  });

  it("raising the pledge is immediate, lowering it takes 30 days and one more split, a lock forbids it", async () => {
    expect(await revertOf(stranger, setPledgeCall(pledge, 6_000))).toMatchObject({ name: "NotProject" });
    // what is already there is split under the share it arrived under
    await pay(pledge, ETH);
    await send(project, setPledgeCall(pledge, 7_500));
    expect(await minePledge()).toMatchObject({ bps: 7_500, next: undefined, totalToFloor: parseEther("0.7"), totalToProject: parseEther("0.7") });

    const announced = await timeOf(await send(project, setPledgeCall(pledge, 1_000)));
    expect(await minePledge()).toMatchObject({ bps: 7_500, next: { bps: 1_000, at: announced + 30 * DAY } });
    // taken back by setting it to what it is
    await send(project, setPledgeCall(pledge, 7_500));
    expect((await minePledge()).next).toBeUndefined();

    const again = await timeOf(await send(project, setPledgeCall(pledge, 1_000)));
    await pay(pledge, ETH);
    await warpTo(again + 30 * DAY);
    // the notice is over, and what arrived before the split is still split the old way
    expect(await minePledge()).toMatchObject({ bps: 7_500, waiting: { toFloor: parseEther("0.75"), toProject: parseEther("0.25") } });
    await send(stranger, flushPledgeCall(pledge));
    expect(await minePledge()).toMatchObject({ bps: 1_000, next: undefined, totalToFloor: parseEther("1.45"), totalToProject: parseEther("0.95") });

    const until = (await readChainTime(client)) + 365 * DAY;
    await send(project, lockPledgeCall(pledge, until));
    expect((await minePledge()).lockedUntil).toBe(until);
    expect(await revertOf(project, setPledgeCall(pledge, 999))).toMatchObject({ name: "Locked", args: [BigInt(until)] });
    expect(await revertOf(project, lockPledgeCall(pledge, until - 1))).toMatchObject({ name: "InvalidLock" });
    await send(project, setPledgeCall(pledge, 2_000));
    expect((await minePledge()).bps).toBe(2_000);
  });

  it("handing it over, and a project whose account cannot receive ETH", async () => {
    await send(project, transferPledgeCall(pledge, multisig));
    expect(await minePledge()).toMatchObject({ project, pendingProject: multisig, byOwner: true });
    expect(await revertOf(stranger, acceptPledgeCall(pledge))).toMatchObject({ name: "NotProject" });
    await send(multisig, acceptPledgeCall(pledge));
    expect(await minePledge()).toMatchObject({ project: multisig, pendingProject: undefined, byOwner: false });
    expect(await revertOf(multisig, withdrawPledgeCall(pledge, multisig))).toMatchObject({ name: "NothingOwed" });

    // the new account refuses ETH: the floor's part still goes through, the project's waits for it
    await client.setCode({ address: multisig, bytecode: "0x60006000fd" });
    await pay(pledge, ETH);
    const { totalToFloor } = await minePledge();
    await send(stranger, flushPledgeCall(pledge));
    expect(await minePledge()).toMatchObject({ totalToFloor: totalToFloor + parseEther("0.2"), owedToProject: parseEther("0.8"), waiting: { toFloor: 0n, toProject: parseEther("0.8") } });
    await client.setCode({ address: multisig, bytecode: "0x" });
    const before = await balanceOf(holder);
    await send(multisig, withdrawPledgeCall(pledge, holder));
    expect((await balanceOf(holder)) - before).toBe(parseEther("0.8"));
    expect((await minePledge()).owedToProject).toBe(0n);
  });

  it("strangers' pledges cannot push the project's, the visitor's or the one that receives the royalties out of the list", async () => {
    // Anybody can pledge to any collection. The page reads the sixty newest, and these are older.
    const crowded = await deploy("TestCollection", project);
    const factory = { address: d.floorPledgeFactory, abi: floorPledgeFactoryAbi } as const;
    const newest = async () => (await client.readContract({ ...factory, functionName: "pledgesOf", args: [crowded, 0n, 1n] }))[0];
    await send(project, createPledgeCall(d, crowded, 10_000, 0));
    const real = await newest();
    await send(holder, createPledgeCall(d, crowded, 5_000, 0));
    const supporters = await newest();
    const strangers = createPledgeCall(d, crowded, 1, 0);
    for (let i = 0; i < 59; i++) await client.writeContract({ ...strangers, account: stranger });
    await send(stranger, strangers); // the last one is waited for: all sixty are on the chain then
    const shown = async (user?: Address) => {
      const { pledges, count } = await readPledges(client, d, crowded, user);
      expect(count).toBe(62);
      return pledges;
    };
    const seen = await shown(holder);
    expect(seen[0]).toMatchObject({ address: real, byOwner: true, receivesRoyalty: false, bps: 10_000 });
    expect(seen.some((p) => p.address === supporters)).toBe(true);
    expect((await shown()).some((p) => p.address === supporters)).toBe(false); // to others it is one of many
    expect(new Set(seen.map((p) => p.address)).size).toBe(seen.length); // none of them twice

    await send(project, raw(crowded, testCollectionAbi, "setRoyalty", [supporters, 500n]));
    expect((await shown())[1]).toMatchObject({ address: supporters, byOwner: false, receivesRoyalty: true });
    // a pledge to another collection never shows, even if this one's royalties go to it
    await send(project, raw(crowded, testCollectionAbi, "setRoyalty", [pledge, 500n]));
    expect((await shown(project)).some((p) => p.address === pledge)).toBe(false);
  });

  it("a collection that restricts transfers: sending works where approving does not; in the strict case the page says it is closed", async () => {
    const restricted = await deploy("MockRestrictedNFT", project);
    const { abi } = artifact("MockRestrictedNFT");
    const nft = (functionName: string, args: readonly unknown[]) => raw(restricted, abi, functionName, args);
    for (const id of [1n, 2n]) await send(holder, nft("mint", [holder, id]));
    const terms = { basePrice: parseEther("0.0001"), maxPrice: ETH, growthBpsPerDay: 1_000, stepDownBps: 1_500 };
    await send(project, configureBidCall(d, restricted, terms));
    // it cannot list a holder's tokens, so the page asks for a number
    expect(await readOwnedTokens(client, restricted, holder)).toBeUndefined();
    expect(await readTestMint(client, restricted, holder)).toBeUndefined();

    // Owners may move their own tokens, contracts may not pull them.
    expect(await readSale(client, d, restricted, holder, 1n)).toEqual({ owned: true, approved: false, route: "send" });
    await send(stranger, depositCall(d, restricted, ETH));
    await send(holder, approveCall(restricted, d.buybackEngine, 1n));
    expect((await revertOf(holder, sellCall(d, restricted, 1n, 0n))).message).toBeTruthy();
    await send(holder, sellBySendingCall(d, restricted, holder, 1n, 0n));
    expect(await ownerOf(restricted, 1n)).toBe(d.vault);

    // Strict: a contract may not even pass on what it owns. Neither way can work, and the page knows
    // before anybody pays for an approval.
    await send(project, nft("setStrict", [true]));
    expect(await readSale(client, d, restricted, holder, 2n)).toEqual({ owned: true, approved: false, route: "closed" });
    // Allowing the two addresses, which is what the project is asked to do, opens it.
    await send(project, nft("allow", [d.buybackEngine, true]));
    await send(project, nft("allow", [d.vault, true]));
    expect((await readSale(client, d, restricted, holder, 2n)).route).toBe("send");
    await send(holder, sellBySendingCall(d, restricted, holder, 2n, 0n));
    expect(await ownerOf(restricted, 2n)).toBe(d.vault);
  });

  it("a contract that does not say who owns it has no steward until the protocol's owner names one", async () => {
    // the wrapped-ETH contract stands in for any contract without an `owner()`
    const seen = await readPledges(client, d, d.weth as Address, project);
    expect(seen).toMatchObject({ pledges: [], count: 0, collectionOwner: undefined, userIsSteward: false });
    await send(owner, raw(d.buybackEngine, buybackEngineAbi, "appointSteward", [d.weth, project]));
    expect((await readPledges(client, d, d.weth as Address, project)).userIsSteward).toBe(true);
    await send(owner, raw(d.buybackEngine, buybackEngineAbi, "appointSteward", [d.weth, zeroAddress]));
    expect((await readPledges(client, d, d.weth as Address, project)).userIsSteward).toBe(false);
  });
});
