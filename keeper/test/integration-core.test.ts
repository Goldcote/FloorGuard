// End-to-end on a deployment of the core alone (PROFILE=core): budgets, floor bids, the vault, pledges and
// the sweeper, and none of the optional modules. See local.ts for the chain and the deployment.
//
// What a sweep needs from outside is made up here: OpenSea's API is a server of this test, and a market and
// a lender (test/contracts/Mocks.sol) stand at the addresses of Seaport 1.6 and Morpho Blue. The market
// takes an order only as its seller signed it, by Seaport's own rules for hashing.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { type Address, parseEther, parseGwei, zeroAddress } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALLOWED_SELECTORS } from "../src/allowlist.ts";
import type { Deployment } from "../src/chain.ts";
import { makeLogger } from "../src/logger.ts";
import { EXIT, runOnce } from "../src/runner.ts";
import { type AdvancedOrder, SEAPORT } from "../src/seaport.ts";
import type { RunReport } from "../src/types.ts";
import { FakeOpenSea, advancedAnswer, basicAnswer, signOrder } from "./fakeOpenSea.ts";
import { A, sellOrder } from "./helpers.ts";
import { CHAIN_ID, KEYS, Local, calls, findings, hasFoundry, only, results } from "./local.ts";

const DAY = 86_400;
const MORPHO: Address = "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb";
const API_KEY = "0123456789abcdef0123456789abcdef";
/** Where the marketplace's fee of 2.5% goes. */
const FEES = A(0xfee);

describe.skipIf(!hasFoundry)("keeper against anvil, on a core deployment", () => {
  const local = new Local();
  const { accounts, send, pay, read, struct, warp, warpTo, keeper } = local;
  const alice = accounts.alice.address;
  let test: Local["test"];
  let d: Deployment;
  let weth: Address;
  let opensea: FakeOpenSea;
  /** The test collection of script/SeedLocal.s.sol, with a budget of 5 ETH and all its royalties pledged. */
  let nft: Address;

  const budget = () => read<bigint>(d.treasury, "Treasury", "budgetOf", [nft]);
  const bid = () => read<bigint>(d.buybackEngine, "BuybackEngine", "currentBid", [nft]);
  const ownerOf = (tokenId: bigint) => read<Address>(nft, "TestCollection", "ownerOf", [tokenId]);
  const newestPledge = async () => (await read<Address[]>(d.floorPledgeFactory, "FloorPledgeFactory", "pledgesOf", [nft, 0n, 1n]))[0]!;
  const codes = (report: RunReport) => findings(report).map((f) => `${f.level}:${f.code}`);
  const monitorOf = (report: RunReport) => report.tasks.find((t) => t.task === "monitor")!;
  const pledges = async () => (await keeper(only("pledges"))).report;

  beforeAll(async () => {
    await local.startChain();
    await local.place(SEAPORT, "MockSeaport");
    // script/Deploy.s.sol gives the sweeper this lender where it finds one
    await local.place(MORPHO, "MockLender");
    local.deploy("core");
    ({ test, d } = local);
    weth = local.json.weth as Address;
    opensea = await FakeOpenSea.start();
  }, 300_000);

  afterAll(async () => {
    await opensea?.stop();
    await local.stop();
  });

  it("starts without the optional modules and says so once", async () => {
    const lines: string[] = [];
    const log = makeLogger("both", (line) => lines.push(line), (line) => lines.push(line));
    const { ctx, report } = await keeper({}, KEYS.keeper, log);
    for (const pass of [report, await runOnce(ctx)]) {
      expect(pass.tasks.map((t) => t.task)).toEqual(["vault", "pledges", "monitor"]);
      expect(pass.tasks.map((t) => t.error).filter(Boolean)).toEqual([]);
      expect(calls(pass)).toEqual([]);
      expect(findings(pass)).toEqual([]);
      expect(pass.exitCode).toBe(EXIT.ok);
    }
    expect(lines.filter((line) => line.includes('"modules_absent"'))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("this deployment has no"))).toEqual([
      "this deployment has no marketplace, predictionMarket, points, vaultRaffle, games, ticketRaffle, lottery, ipLicenseManager, pushFloorOracle; " +
        "off for that reason: prediction, points, vaultRaffle, lottery, ticketRaffle, games",
    ]);
    // the four owned contracts of the core, and not a word about what is not there
    const summary = monitorOf(report).summary!;
    expect(summary).toContain(`owner: expected ${d.owner}; 4 of 4 contracts match`);
    expect(summary.join("\n")).not.toMatch(/games|raffle|lottery|bet|market|points/i);
  });

  it("describes a new bid on its way up, and finds nothing wrong with it", async () => {
    nft = local.seed();
    const { report } = await keeper(only("monitor"));
    expect(monitorOf(report).summary![0]).toMatch(
      new RegExp(`^${nft}: budget 5 ETH, .* bid 0\\.0001\\d* ETH \\(on its way up to its base of 0\\.9 ETH, there in 3\\.3d\\), .* never filled`),
    );
    expect(findings(report)).toEqual([]);
  });

  it("flushes a pledge: the budget grows by exactly what was waiting, and the next pass sends nothing", async () => {
    const pledge = await newestPledge();
    const start = await budget();
    // the seed script has left 0.2 ETH in a pledge of 100%
    expect(await read<readonly [bigint, bigint]>(pledge, "FloorPledge", "pending")).toEqual([parseEther("0.2"), 0n]);
    const { report } = await keeper();
    expect(calls(report)).toEqual(["floorPledge.flush:confirmed"]);
    expect(results(report)[0]!.to).toBe(pledge);
    expect(await budget()).toBe(start + parseEther("0.2"));
    expect(await test.getBalance({ address: pledge })).toBe(0n);
    expect(calls((await keeper()).report)).toEqual([]);
    expect(await budget()).toBe(start + parseEther("0.2"));

    // some marketplaces pay in wrapped ETH
    await send("alice", weth, "MockWETH", "deposit", [], parseEther("0.3"));
    await send("alice", weth, "MockWETH", "transfer", [pledge, parseEther("0.3")]);
    expect(calls(await pledges())).toEqual(["floorPledge.flush:confirmed"]);
    expect(await budget()).toBe(start + parseEther("0.5"));

    // small change waits until there is enough of it...
    await pay("alice", pledge, parseEther("0.009"));
    expect(calls(await pledges())).toEqual([]);
    await pay("alice", pledge, parseEther("0.001"));
    // ...and until the gas for it is cheap: at 30 gwei a flush costs more than a tenth of 0.01 ETH
    await test.setNextBlockBaseFeePerGas({ baseFeePerGas: parseGwei("30") });
    await test.mine({ blocks: 1 });
    const dear = await pledges();
    expect(calls(dear)).toEqual(["floorPledge.flush:waiting"]);
    expect(dear.exitCode).toBe(EXIT.ok);
    await test.setNextBlockBaseFeePerGas({ baseFeePerGas: parseGwei("1") });
    await test.mine({ blocks: 1 });
    expect(calls(await pledges())).toEqual(["floorPledge.flush:confirmed"]);
    expect(await budget()).toBe(start + parseEther("0.51"));
  });

  it("does not flush again and again for money a project cannot take", async () => {
    // the NFT contract itself is the project here, and it has no way to receive ETH
    await test.impersonateAccount({ address: nft });
    await test.setBalance({ address: nft, value: parseEther("1") });
    await send(nft, d.floorPledgeFactory, "FloorPledgeFactory", "create", [nft, 2_500, 0]);
    const pledge = await newestPledge();
    const start = await budget();

    await pay("alice", pledge, parseEther("0.4"));
    expect(calls(await pledges())).toEqual(["floorPledge.flush:confirmed"]);
    expect(await budget()).toBe(start + parseEther("0.1"));
    expect(await read<bigint>(pledge, "FloorPledge", "owedToProject")).toBe(parseEther("0.3"));

    const again = await pledges();
    expect(calls(again)).toEqual([]);
    expect(findings(again)).toMatchObject([{ level: "info", code: "pledge_undelivered", message: expect.stringContaining("could not be paid 0.3 ETH") }]);
    expect(again.exitCode).toBe(EXIT.ok);

    // 0.304 ETH are in it now, but only 0.004 ETH of them are new
    await pay("alice", pledge, parseEther("0.004"));
    expect(calls(await pledges())).toEqual([]);
    await pay("alice", pledge, parseEther("0.1"));
    expect(calls(await pledges())).toEqual(["floorPledge.flush:confirmed"]);
    expect(await budget()).toBe(start + parseEther("0.126"));
  });

  describe("the sweep", () => {
    const sweep = async (overrides: Record<string, string> = {}) =>
      (await keeper({ ...only("sweep"), KEEPER_OPENSEA_API_KEY: API_KEY, KEEPER_OPENSEA_URL: opensea.url, KEEPER_OPENSEA_CHAIN: "ethereum", ...overrides })).report;

    /** Alice lists a token on OpenSea: she signs, and nothing happens on the chain. */
    const list = async (tokenId: bigint, price: string): Promise<AdvancedOrder> => {
      const now = await local.now();
      const total = parseEther(price);
      const paid = (amount: bigint, recipient: Address) => ({ itemType: 0, token: zeroAddress, identifierOrCriteria: 0n, startAmount: amount, endAmount: amount, recipient });
      const order = sellOrder({
        offerer: alice,
        offer: [{ itemType: 2, token: nft, identifierOrCriteria: tokenId, startAmount: 1n, endAmount: 1n }],
        consideration: [paid(total - total / 40n, alice), paid(total / 40n, FEES)],
        startTime: now - 60n,
        endTime: now + BigInt(90 * DAY),
        salt: tokenId,
      });
      return signOrder(order, accounts.alice, CHAIN_ID);
    };

    it("buys a listing below the bid with borrowed money, sells it into the bid and keeps the difference", async () => {
      await send("alice", nft, "TestCollection", "mint", [5n]); // tokens 11 to 15
      await send("alice", nft, "TestCollection", "setApprovalForAll", [SEAPORT, true]);
      await send("bob", weth, "MockWETH", "deposit", [], parseEther("10"));
      await send("bob", weth, "MockWETH", "transfer", [MORPHO, parseEther("10")]);
      opensea.list(nft, "test-tiles", [await list(11n, "0.7")], (order, fulfiller) => advancedAnswer(order, fulfiller, CHAIN_ID));

      // while the bid is far below any profit there is nothing to ask OpenSea
      expect(calls(await sweep())).toEqual([]);
      expect(opensea.paths).toEqual([]);

      await warp(13 * 6 * 3_600 + 2_131);
      expect(await bid()).toBeGreaterThanOrEqual(parseEther("0.9"));
      const everyone = () => Promise.all([budget(), ...[accounts.keeper.address, alice, FEES].map((address) => test.getBalance({ address }))]);
      const [budgetBefore, keeperBefore, aliceBefore, feesBefore] = await everyone();
      const report = await sweep();
      expect(calls(report)).toEqual(["floorSweeper.sweep:confirmed"]);
      expect(report.exitCode).toBe(EXIT.ok);

      const [done] = results(report);
      expect((await test.getTransaction({ hash: done!.txHash! })).value).toBe(0n);
      expect(await ownerOf(11n)).toBe(d.vault);
      const [budgetAfter, keeperAfter, aliceAfter, feesAfter] = await everyone();
      const paidByTheBid = budgetBefore! - budgetAfter!;
      expect(paidByTheBid).toBeGreaterThanOrEqual(parseEther("0.9"));
      expect(aliceAfter! - aliceBefore!).toBe(parseEther("0.6825"));
      expect(feesAfter! - feesBefore!).toBe(parseEther("0.0175"));
      // the whole difference is the keeper's, less its gas; nothing stays behind with the lender or the sweeper
      expect(keeperAfter! - keeperBefore!).toBe(paidByTheBid - parseEther("0.7") - done!.costWei!);
      expect(await read<bigint>(weth, "MockWETH", "balanceOf", [MORPHO])).toBe(parseEther("10"));
      expect(await read<bigint>(weth, "MockWETH", "balanceOf", [d.floorSweeper])).toBe(0n);
      expect(await test.getBalance({ address: d.floorSweeper })).toBe(0n);
    });

    it("leaves a listing alone that cannot be bought, takes the next one, and makes one sale a pass", async () => {
      const cache = { KEEPER_CACHE_FILE: join(local.dir, "cache.json") };
      // OpenSea may go on listing what has been sold. A simulation shows it, and it is not tried again for an hour.
      const stale = await sweep(cache);
      expect(calls(stale)).toEqual(["floorSweeper.sweep:skipped"]);
      expect(codes(stale)).toEqual(["info:simulation_reverted"]);
      expect(stale.exitCode).toBe(EXIT.ok);
      const asked = opensea.received.length;
      expect(calls(await sweep(cache))).toEqual([]);
      expect(opensea.paths.slice(asked).filter((path) => path.startsWith("POST"))).toEqual([]);

      // three more, in the short form OpenSea uses for most orders; alice has given the cheapest away meanwhile
      const orders = [await list(12n, "0.3"), await list(13n, "0.4"), await list(14n, "0.5")];
      await send("alice", nft, "TestCollection", "transferFrom", [alice, accounts.bob.address, 12n]);
      opensea.list(nft, "test-tiles", orders, (order) => basicAnswer(order, CHAIN_ID));
      expect(calls(await sweep(cache))).toEqual(["floorSweeper.sweep:skipped", "floorSweeper.sweep:confirmed"]);
      expect([await ownerOf(12n), await ownerOf(13n), await ownerOf(14n)]).toEqual([accounts.bob.address, d.vault, alice]);

      opensea.list(nft, "test-tiles", orders.slice(2), (order) => basicAnswer(order, CHAIN_ID));
      expect(calls(await sweep(cache))).toEqual(["floorSweeper.sweep:confirmed"]);
      expect(await ownerOf(14n)).toBe(d.vault);
    });

    it("stops while the bid is on hold, which the monitor warns about", async () => {
      opensea.list(nft, "test-tiles", [await list(15n, "0.1")], (order) => basicAnswer(order, CHAIN_ID));
      const { basePrice, maxPrice } = await struct<{ basePrice: bigint; maxPrice: bigint }>(d.buybackEngine, "BuybackEngine", "bids", [nft]);
      await send("owner", d.buybackEngine, "BuybackEngine", "lowerBid", [nft, basePrice, maxPrice, false]);
      expect(calls(await sweep())).toEqual([]);
      const { report } = await keeper(only("monitor"));
      expect(codes(report)).toEqual(["warn:bid_on_hold"]);
      expect(report.exitCode).toBe(EXIT.attention);
      expect(monitorOf(report).summary![0]).toMatch(/bid 0 ETH \(on hold\), .* last fill \d+[sm] ago/);

      // when the protocol owner lets it run again, it starts from the bottom like a new one
      await send("owner", d.buybackEngine, "BuybackEngine", "configureBid", [nft, parseEther("0.9"), parseEther("1.5"), 1_000, 500, true]);
      const { report: reopened } = await keeper(only("monitor"));
      expect(codes(reopened)).toEqual([]);
      expect(monitorOf(reopened).summary![0]).toMatch(/on its way up to its base of 0\.9 ETH/);
      expect(calls(await sweep())).toEqual([]);
    });
  });

  it("follows an announced lower pledge: the old share holds until the first flush after the notice", async () => {
    await send("alice", d.floorPledgeFactory, "FloorPledgeFactory", "create", [nft, 5_000, 0]);
    const pledge = await newestPledge();
    await send("alice", pledge, "FloorPledge", "setPledge", [1_000]);
    const lowering = (report: RunReport) => findings(report).filter((f) => f.code === "pledge_lowering").map((f) => `${f.level}: ${f.message}`);
    const announced = await pledges();
    expect(calls(announced)).toEqual([]);
    expect(lowering(announced)).toEqual([`info: the pledge ${pledge} to ${nft} goes down from 50% to 10% with the first flush after another 30.0d`]);

    await warp(30 * DAY);
    const start = await budget();
    await pay("alice", pledge, parseEther("0.2"));
    const last = await pledges();
    expect(calls(last)).toEqual(["floorPledge.flush:confirmed"]);
    expect(lowering(last)).toEqual([`info: the pledge ${pledge} to ${nft} goes down from 50% to 10% with the next flush`]);
    expect(await budget()).toBe(start + parseEther("0.1"));

    await pay("alice", pledge, parseEther("0.2"));
    const lowered = await pledges();
    expect(calls(lowered)).toEqual(["floorPledge.flush:confirmed"]);
    expect(lowering(lowered)).toEqual([]);
    expect(await budget()).toBe(start + parseEther("0.12"));
  });

  it("takes a holding to a public auction without a raffle, and its price goes back to the budget", async () => {
    const vault = async (overrides: Record<string, string> = {}) => {
      const { report } = await keeper({ ...only("vault"), ...overrides });
      const { metrics } = report.tasks[0]!;
      // the daily floor sample comes with any pass that finds a fresh price
      return { metrics, calls: calls(report).filter((c) => !c.startsWith("vault.sampleFloor")) };
    };
    // the seed script has let the collection take part in the players' share; without a raffle nothing is set aside
    expect(await vault()).toMatchObject({ calls: [], metrics: { locked: 3, forPlayers: 0, unlocked: 0, onAuction: 0 } });

    await send("owner", d.vault, "Vault", "governanceUnlock", [1n]);
    await warp(30 * DAY + 60);
    expect((await vault({ KEEPER_VAULT_START_AUCTION: "true" })).calls).toEqual(["vault.startAuction:confirmed"]);
    const auction = await struct<{ startPrice: bigint; endPrice: bigint; startTime: number }>(d.vault, "Vault", "auctions", [1n]);
    expect(BigInt(auction.startTime)).toBe((await local.now()) + BigInt(DAY));
    expect(auction.startPrice).toBe(auction.endPrice * 16n);

    await warpTo(BigInt(auction.startTime) + BigInt(4 * DAY));
    const start = await budget();
    await send("bob", d.vault, "Vault", "buy", [1n], auction.endPrice);
    expect(await ownerOf(11n)).toBe(accounts.bob.address);
    expect(await budget()).toBe(start + auction.endPrice);
    expect(await vault()).toMatchObject({ calls: [], metrics: { locked: 2, unlocked: 0, onAuction: 0 } });
  });

  it("runs from the command line with a keystore made by cast, and keeps every secret to itself", () => {
    const password = "correct horse battery";
    execFileSync("cast", ["wallet", "import", "floorguard-keeper", "--private-key", KEYS.keeper, "--unsafe-password", password, "--keystore-dir", local.dir], { stdio: "pipe" });
    const keystore = { KEEPER_KEYSTORE: join(local.dir, "floorguard-keeper"), KEEPER_KEYSTORE_PASSWORD: password };
    const secrets = [password, KEYS.keeper.slice(2), API_KEY];
    const said = (run: { stdout: string; stderr: string }) => run.stdout + run.stderr;

    const once = local.run(["once"], { ...keystore, KEEPER_TASK_SWEEP: "on", KEEPER_OPENSEA_API_KEY: API_KEY, KEEPER_OPENSEA_URL: "http://127.0.0.1:9", KEEPER_OPENSEA_CHAIN: "ethereum" });
    const lines = once.stdout.trim().split("\n").map((line) => JSON.parse(line) as { event: string; level: string; code?: string; keeper?: string });
    // nobody answers at that address, which is a warning and no reason to fail
    expect(lines.filter((l) => l.code === "opensea_error")).toHaveLength(1);
    expect(once.status).toBe(EXIT.attention);
    expect(lines.filter((l) => l.event === "modules_absent")).toHaveLength(1);
    expect(lines.find((l) => l.event === "run_start")!.keeper).toBe(accounts.keeper.address);
    expect(lines.filter((l) => l.level === "error")).toEqual([]);
    expect(lines.at(-1)!.event).toBe("run_done");
    for (const secret of secrets) expect(said(once).toLowerCase()).not.toContain(secret);

    // on a chain with real money, a key in the clear is refused before anything else happens
    const refused = local.run(["once"], { KEEPER_CHAIN_ID: "1", KEEPER_PRIVATE_KEY: KEYS.keeper });
    expect(refused.status).toBe(EXIT.fatal);
    expect(said(refused)).toContain("cast wallet import");
    for (const secret of secrets) expect(said(refused).toLowerCase()).not.toContain(secret);
  }, 60_000);

  it("never sent anything but allowlisted calls without ETH, to the vault, the sweeper and the factory's pledges", async () => {
    const { startAuction, sampleFloor } = ALLOWED_SELECTORS.vault;
    const { sweep } = ALLOWED_SELECTORS.floorSweeper;
    const { flush } = ALLOWED_SELECTORS.floorPledge;
    const sent = await local.sentByKeeper();
    for (const tx of sent) {
      expect(tx.value).toBe(0n);
      const isPledge = await read<boolean>(d.floorPledgeFactory, "FloorPledgeFactory", "isPledge", [tx.to]);
      const allowed = isPledge ? [flush] : tx.to === d.vault.toLowerCase() ? [startAuction, sampleFloor] : tx.to === d.floorSweeper.toLowerCase() ? [sweep] : [];
      expect(allowed, `sent to ${tx.to}`).toContain(tx.input.slice(0, 10));
      if (isPledge) expect(tx.input).toBe(flush);
    }
    expect(sent.filter((tx) => tx.input.startsWith(sweep!))).toHaveLength(3);
    expect(sent.filter((tx) => tx.input === flush)).toHaveLength(7);
  });
});
