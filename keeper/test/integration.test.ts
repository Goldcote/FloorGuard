// End-to-end on a chain of its own (see local.ts). Skipped where Foundry is not installed.
//
// The test deploys all of the protocol, sets it up, and plays about six months of protocol life against the
// keeper. The keeper signs with anvil key #1, which owns nothing; everything that needs the owner (anvil key
// #0), a player or the mock randomness is done by the test. At the end the keeper gets the state that
// script/SeedLocal.s.sol leaves behind. integration-core.test.ts is about a deployment without the optional
// modules.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Address, type Hex, encodeAbiParameters, getAddress, keccak256, parseEther, zeroAddress } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALLOWED_SELECTORS } from "../src/allowlist.ts";
import type { Deployment } from "../src/chain.ts";
import { loadConfig } from "../src/config.ts";
import { silentLogger } from "../src/logger.ts";
import { EXIT, createContext, watch } from "../src/runner.ts";
import type { RunReport } from "../src/types.ts";
import { KEYS, Local, calls, findings, hasFoundry, only, results } from "./local.ts";

const DAY = 86_400;

describe.skipIf(!hasFoundry)("keeper against anvil", () => {
  const local = new Local();
  const { accounts, send, read, struct, warp, warpTo } = local;
  let test: Local["test"];
  let d: Deployment;
  let nft: Address;
  let vaultRandomness: Address;

  // The vault task is off unless a test turns it on: once the oracle has a fresh price it samples the floor
  // every day, which would add a call to every pass of the tests about other contracts.
  const keeper = (overrides: Record<string, string> = {}, key?: Hex | null) => local.keeper({ KEEPER_TASK_VAULT: "off", ...overrides }, key);

  /** One floor-type sale on the marketplace: `buyer` bids on the collection, the owner sells `tokenId`. */
  async function trade(buyer: "alice" | "bob", tokenId: bigint, price: bigint) {
    const now = (await test.getBlock()).timestamp;
    await send(buyer, d.marketplace, "Marketplace", "makeCollectionOffer", [nft, 1n, now + 3_600n], price);
    const offerId = await read<bigint>(d.marketplace, "Marketplace", "offerCount");
    await send("owner", d.marketplace, "Marketplace", "acceptOffer", [offerId, tokenId, 0n]);
  }

  beforeAll(async () => {
    await local.startChain();
    local.deploy("full");
    ({ test, d } = local);
    vaultRandomness = getAddress(local.json.vaultRandomness as string);

    // ---- seed: what script/SeedLocal.s.sol sets up, plus players other than the owner
    // The few points this test earns could never outweigh a prize's cost: turn off the check that scales
    // a raffle's minimum points with what the Vault paid for the prize.
    await send("owner", d.vaultRaffle, "VaultRaffle", "setPointsPerPrizeWei", [0n]);
    nft = await local.create("MockNFT");
    for (let tokenId = 1n; tokenId <= 10n; tokenId++) await send("owner", nft, "MockNFT", "mint", [accounts.owner.address, tokenId]);
    for (const operator of [d.marketplace, d.buybackEngine, d.ticketRaffle]) {
      await send("owner", nft, "MockNFT", "setApprovalForAll", [operator, true]);
    }
    await send("owner", d.marketplace, "Marketplace", "setCollectionSupport", [nft, true]);
    // this collection takes part in the players' share: every fifth purchase becomes a prize
    await send("owner", d.vault, "Vault", "setPlayersCollection", [nft, true]);
    await send("owner", d.buybackEngine, "BuybackEngine", "configureBid", [nft, parseEther("0.9"), parseEther("1.5"), 1_000, 500, true]);
    await send("owner", d.treasury, "Treasury", "deposit", [nft], parseEther("5"));
    // the bid opens at 0.0001 ETH and doubles every six hours: 13 doublings and 2,131 seconds to 0.9 ETH
    expect(await read<bigint>(d.buybackEngine, "BuybackEngine", "currentBid", [nft])).toBe(parseEther("0.0001"));
    await warp(13 * 6 * 3_600 + 2_131);
    expect(await read<bigint>(d.buybackEngine, "BuybackEngine", "currentBid", [nft])).toBe(parseEther("0.9"));

    // a prediction market: one hour of betting, settles after a day
    await send("owner", d.pushFloorOracle, "PushFloorOracle", "setReporter", [accounts.owner.address, true]);
    await send("owner", d.pushFloorOracle, "PushFloorOracle", "pushFloor", [nft, parseEther("1")]);
    await send("owner", d.predictionMarket, "PredictionMarket", "setCollectionSupport", [nft, true]);
    await send("owner", d.predictionMarket, "PredictionMarket", "createMarket", [nft, 3_600n, BigInt(DAY)]);
    await send("alice", d.predictionMarket, "PredictionMarket", "placeBet", [1n, true], parseEther("0.5"));
    await send("bob", d.predictionMarket, "PredictionMarket", "placeBet", [1n, false], parseEther("0.3"));
    // and a second one that settles a day later, for the watch mode
    await send("owner", d.predictionMarket, "PredictionMarket", "createMarket", [nft, 3_600n, BigInt(2 * DAY)]);
    await send("alice", d.predictionMarket, "PredictionMarket", "placeBet", [2n, true], parseEther("0.2"));
    await send("bob", d.predictionMarket, "PredictionMarket", "placeBet", [2n, false], parseEther("0.2"));

    // games: a bankroll and one bet whose randomness will never arrive
    await send("owner", d.games, "Games", "setCollectionSupport", [nft, true]);
    await send("owner", d.games, "Games", "fundBankroll", [], parseEther("50"));
    await send("alice", d.games, "Games", "play", [nft, 5_000n], parseEther("0.01"));

    // a ticket raffle of token 10: five tickets sold, the minimum
    await send("owner", d.ticketRaffle, "TicketRaffle", "setCollectionSupport", [nft, true]);
    await send("owner", d.ticketRaffle, "TicketRaffle", "create", [nft, 10n, parseEther("0.05"), 5, 40, BigInt(3 * DAY)]);
    await send("alice", d.ticketRaffle, "TicketRaffle", "buy", [1n, 3], parseEther("0.15"));
    await send("bob", d.ticketRaffle, "TicketRaffle", "buy", [1n, 2], parseEther("0.1"));

    // a weekly lottery with five tickets sold
    await send("owner", d.lottery, "Lottery", "setConfig", [nft, parseEther("0.01"), BigInt(7 * DAY), true]);
    await send("alice", d.lottery, "Lottery", "buy", [nft, 5], parseEther("0.05"));

    // a vault holding: the owner sells token 1 into the floor bid, at its base of 0.9 ETH
    await send("owner", d.buybackEngine, "BuybackEngine", "sell", [nft, 1n, 0n]);

    // fees, and so pending points, for bob and the owner
    await trade("bob", 2n, parseEther("1"));
  }, 300_000);

  afterAll(() => local.stop());

  it("is not the owner and sends nothing in dry-run", async () => {
    expect(accounts.keeper.address).not.toBe(d.owner);
    const blockBefore = await test.getBlockNumber();
    const { report } = await keeper({}, null);
    expect(report.dryRun).toBe(true);
    expect(report.keeper).toBeNull();
    // pending points exist, so the scheduled flush is due: it is simulated and reported, not sent
    expect(calls(report)).toEqual(["points.flushMany:dry-run"]);
    // nothing reached the points contract while it ran
    for (let n = blockBefore + 1n; n <= (await test.getBlockNumber()); n++) {
      const block = await test.getBlock({ blockNumber: n, includeTransactions: true });
      expect(block.transactions.filter((tx) => tx.to?.toLowerCase() === d.points.toLowerCase())).toEqual([]);
    }
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address])).toBeGreaterThan(0n);
    expect(await read<bigint>(d.points, "Points", "totalPoints")).toBe(0n);
  });

  it("flushes pending points on schedule and reports the monitoring figures", async () => {
    const pendingBob = await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address]);
    expect(pendingBob).toBeGreaterThan(0n);

    const { report } = await keeper();
    expect(calls(report)).toEqual(["points.flushMany:confirmed"]);
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address])).toBe(0n);
    expect(await read<bigint>(d.points, "Points", "pointsOf", [accounts.bob.address])).toBe(pendingBob);
    expect(report.spentWei).toBeGreaterThan(0n);

    const monitor = report.tasks.find((t) => t.task === "monitor")!;
    expect(monitor.error).toBeUndefined();
    expect(monitor.summary!.some((line) => line.startsWith(nft))).toBe(true);
    expect(monitor.metrics!.waitingForRandomness).toBe(1); // alice's bet
    // nothing unexpected about owners or randomness providers on a fresh local deployment
    expect(monitor.findings.filter((f) => f.level === "error")).toEqual([]);

    // a second pass finds nothing left to do
    const again = await keeper();
    expect(calls(again.report)).toEqual([]);
  });

  it("resolves a market at the first price published after its settlement time, and refunds a late bet", async () => {
    await warp(DAY + 60);

    // past the settlement time, but the only price is from before it: the keeper waits and says so
    const waiting = await keeper();
    expect(calls(waiting.report)).toEqual(["games.refund:confirmed"]);
    expect(findings(waiting.report).some((f) => f.code === "market_waiting_for_price")).toBe(true);
    expect((await struct<{ outcome: number }>(d.predictionMarket, "PredictionMarket", "markets", [1n])).outcome).toBe(0);
    // the bet placed more than a day ago was refunded: the wager is back and the bet is gone
    expect((await struct<{ player: Address }>(d.games, "Games", "bets", [1n])).player).toBe(zeroAddress);
    expect(await read<bigint>(d.games, "Games", "reserved")).toBe(0n);

    // the reporter publishes the first price after settlement: 1.1 ETH, up 10%
    await send("owner", d.pushFloorOracle, "PushFloorOracle", "pushFloor", [nft, parseEther("1.1")]);
    const { report } = await keeper();
    expect(calls(report)).toEqual(["predictionMarket.resolve:confirmed"]);
    expect((await struct<{ outcome: number }>(d.predictionMarket, "PredictionMarket", "markets", [1n])).outcome).toBe(1); // Higher

    // a later price that the losing side would have preferred changes nothing
    await send("owner", d.pushFloorOracle, "PushFloorOracle", "pushFloor", [nft, parseEther("0.5")]);
    const after = await keeper();
    expect(calls(after.report)).toEqual([]);
    expect((await struct<{ outcome: number }>(d.predictionMarket, "PredictionMarket", "markets", [1n])).outcome).toBe(1);
  });

  it("in watch mode, resolves a market within seconds of the price being published", async () => {
    await warp(DAY);
    const ctx = await createContext(
      loadConfig({
        ...local.env(),
        KEEPER_PRIVATE_KEY: KEYS.keeper,
        // a long poll interval: only the oracle's event or the fast poll for a waiting market can be this quick
        KEEPER_POLL_SECONDS: "600",
        KEEPER_FAST_POLL_SECONDS: "1",
      }),
      silentLogger,
    );
    const controller = new AbortController();
    const loop = watch(ctx, controller.signal);
    try {
      // the loop has made its first pass and found market 2 waiting for a price
      await new Promise((r) => setTimeout(r, 1_500));
      const outcome = async () => (await struct<{ outcome: number }>(d.predictionMarket, "PredictionMarket", "markets", [2n])).outcome;
      expect(await outcome()).toBe(0);

      await send("owner", d.pushFloorOracle, "PushFloorOracle", "pushFloor", [nft, parseEther("0.9")]);
      const published = Date.now();
      while ((await outcome()) === 0 && Date.now() - published < 15_000) await new Promise((r) => setTimeout(r, 100));
      expect(await outcome()).toBe(2); // Lower: 0.9 against a start price of 1
      expect(Date.now() - published).toBeLessThan(5_000);
    } finally {
      controller.abort();
      await loop;
    }
  }, 40_000);

  it("closes a ticket raffle that has ended and settles it once a winner is drawn", async () => {
    await warp(DAY);
    const closed = await keeper();
    expect(calls(closed.report)).toEqual(["ticketRaffle.close:confirmed"]);
    expect((await struct<{ status: number }>(d.ticketRaffle, "TicketRaffle", "raffles", [1n])).status).toBe(2); // Drawing

    // nothing to do while the randomness is outstanding
    expect(calls((await keeper()).report)).toEqual([]);

    // the mock provider answers: ticket 0 belongs to alice
    await send("bob", d.ticketRaffleRandomness!, "MockRandomness", "fulfill", [1n, 0n]);
    const settled = await keeper();
    expect(calls(settled.report)).toEqual(["ticketRaffle.settle:confirmed"]);
    expect((await struct<{ status: number }>(d.ticketRaffle, "TicketRaffle", "raffles", [1n])).status).toBe(4); // Settled
    expect(await read<Address>(nft, "MockNFT", "ownerOf", [10n])).toBe(accounts.alice.address);
  });

  it("draws a lottery round that has ended", async () => {
    await warp(4 * DAY);
    const { report } = await keeper();
    expect(calls(report)).toEqual(["lottery.draw:confirmed"]);
    expect((await struct<{ status: number }>(d.lottery, "Lottery", "rounds", [1n])).status).toBe(2); // Drawing

    await send("bob", d.lotteryRandomness!, "MockRandomness", "fulfill", [1n, 3n]);
    const round = await struct<{ status: number; winner: Address }>(d.lottery, "Lottery", "rounds", [1n]);
    expect(round.status).toBe(3); // Won
    expect(round.winner).toBe(accounts.alice.address);
    expect(calls((await keeper()).report)).toEqual([]);
  });

  it("samples the floor daily, requests the unlock draw once a holding takes part, and unlocks the holding it picks", async () => {
    const holding = async (id: bigint) =>
      struct<{ status: number; acquiredAt: number; lockedUntil: number }>(d.vault, "Vault", "holdings", [id]);
    const h1 = await holding(1n);
    const acquiredAt = BigInt(h1.acquiredAt);
    const lockedUntil = BigInt(h1.lockedUntil);
    expect(lockedUntil - acquiredAt).toBe(90n * BigInt(DAY));
    expect(await read<boolean>(d.vault, "Vault", "isPlayersHolding", [1n])).toBe(false);

    // Passes two hours into a sample interval, so that a pass and the checks after it share one interval.
    // The first such moment after the lock has ended is the first whose draw the holding is in. It is on
    // the day the lock ends when that is before 02:00 UTC, which depends on when the test is run.
    const day = BigInt(DAY);
    const sameDay = lockedUntil - (lockedUntil % day) + 7_200n;
    const eligible = sameDay >= lockedUntil ? sameDay : sameDay + day;
    const first = eligible - 16n * day;
    for (let tokenId = 100n; tokenId < 130n; tokenId++) await send("owner", nft, "MockNFT", "mint", [accounts.owner.address, tokenId]);
    let token = 100n;

    // Sixteen days before the holding can take part: one floor sample a day, and no draw is requested,
    // because no holding could use it. A floor-type sale every other day keeps the sales oracle fresh.
    for (let at = first; at < eligible; at += day) {
      await warpTo(at);
      const sales = at === first ? 3 : (at - first) / day % 2n === 0n ? 1 : 0;
      for (let i = 0; i < sales; i++) await trade("bob", token++, parseEther("1.3"));
      const { report } = await keeper(only("vault"));
      expect(calls(report), `day ${(at - acquiredAt) / day}`).toEqual(["vault.sampleFloor:confirmed"]);
      // a second pass in the same interval has nothing to do
      if (at === first) {
        expect(calls((await keeper(only("vault"))).report)).toEqual([]);
        expect((await read<readonly [boolean, bigint]>(d.vault, "Vault", "medianFloor", [nft]))[0]).toBe(false);
      }
    }
    expect(await read<bigint>(d.vault, "Vault", "sampleCount", [nft])).toBe(16n);
    expect(await read<number>(d.vault, "Vault", "roundRequestedAt")).toBe(0);

    // The first day the holding takes part: the 17th sample makes the median usable, at 1.3 ETH against
    // the 1.17 ETH (130%) required, so the draw is requested too.
    const draw = async (at: bigint, sales: number) => {
      await warpTo(at);
      for (let i = 0; i < sales; i++) await trade("bob", token++, parseEther("1.3"));
      const { report } = await keeper(only("vault"));
      expect(calls(report)).toEqual(["vault.sampleFloor:confirmed", "vault.requestUnlockRound:confirmed"]);
      const [usable, median] = await read<readonly [boolean, bigint]>(d.vault, "Vault", "medianFloor", [nft]);
      expect(usable).toBe(true);
      expect(median).toBe(parseEther("1.3"));
      const requestId = await read<bigint>(d.vault, "Vault", "roundRequestId");
      const requestedAt = BigInt(await read<number>(d.vault, "Vault", "roundRequestedAt"));
      const chance = await read<bigint>(d.vault, "Vault", "drawChanceBps", [requestedAt - acquiredAt]);
      expect(chance).toBeGreaterThanOrEqual(50n);
      expect(chance).toBeLessThan(60n);
      return { requestId, chance };
    };
    // Vault.isPicked: keccak256(abi.encode(seed, vaultId)) % 10_000 < drawChanceBps(age)
    const roll = (word: bigint, vaultId: bigint) =>
      BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [word, vaultId]))) % 10_000n;

    // the provider answers with a word that does not pick holding 1: nothing to unlock, and nothing more today
    const today = await draw(eligible, 1);
    let miss = 0n;
    while (roll(miss, 1n) < today.chance) miss++;
    await send("alice", vaultRandomness, "MockRandomness", "fulfill", [today.requestId, miss]);
    expect(await read<boolean>(d.vault, "Vault", "isPicked", [1n])).toBe(false);
    const missed = await keeper(only("vault"));
    expect(calls(missed.report)).toEqual([]);
    expect(findings(missed.report).some((f) => f.code === "waiting_for_draw")).toBe(true);

    // the next day's word picks it (a draw can be requested a full day after the last request)
    const tomorrow = await draw(eligible + day + 600n, 0);
    let hit = 0n;
    while (roll(hit, 1n) >= tomorrow.chance) hit++;
    await send("alice", vaultRandomness, "MockRandomness", "fulfill", [tomorrow.requestId, hit]);
    expect(await read<boolean>(d.vault, "Vault", "isPicked", [1n])).toBe(true);
    expect(await read<boolean>(d.vault, "Vault", "canUnlock", [1n])).toBe(true);

    const { report } = await keeper({ KEEPER_TASK_VAULT: "on" });
    // the sales also credited points, and the vault-only passes did not activate them
    expect(calls(report).sort()).toEqual(["points.flushMany:confirmed", "vault.unlock:confirmed"]);
    expect((await holding(1n)).status).toBe(2); // Unlocked
    // the floor multiple at the holding's age when the draw was requested: just under 130%
    const bps = await read<bigint>(d.vault, "Vault", "unlockBpsOf", [1n]);
    expect(bps).toBeLessThan(13_000n);
    expect(bps).toBeGreaterThan(12_900n);

    // the governance window is open: the keeper reports the unlocked holding and leaves it alone
    const idle = await keeper({ KEEPER_TASK_VAULT: "on" });
    expect(calls(idle.report)).toEqual([]);
    expect(findings(idle.report).some((f) => f.code === "holding_unlocked")).toBe(true);

    // Four more purchases. Every fifth purchase of a collection is set aside for players: holding 5 is
    // locked for 30 days and then goes to the raffle; holdings 2 to 4 wait for the draw like holding 1.
    await send("owner", d.treasury, "Treasury", "deposit", [nft], parseEther("10"));
    for (let tokenId = 200n; tokenId < 204n; tokenId++) {
      await send("owner", nft, "MockNFT", "mint", [accounts.owner.address, tokenId]);
      await send("owner", d.buybackEngine, "BuybackEngine", "sell", [nft, tokenId, 0n]);
    }
    expect(await read<bigint>(d.vault, "Vault", "holdingCount")).toBe(5n);
    for (const id of [2n, 3n, 4n]) expect(await read<boolean>(d.vault, "Vault", "isPlayersHolding", [id])).toBe(false);
    expect(await read<boolean>(d.vault, "Vault", "isPlayersHolding", [5n])).toBe(true);
    const h5 = await holding(5n);
    expect(BigInt(h5.lockedUntil) - BigInt(h5.acquiredAt)).toBe(30n * day);
    // nothing to do for them yet: holdings 2 to 4 are in their minimum lock, holding 5 in its players' lock
    const waiting = await keeper(only("vault"));
    expect(calls(waiting.report)).toEqual([]);
    expect(waiting.report.tasks.find((t) => t.task === "vault")!.metrics).toMatchObject({ locked: 4, forPlayers: 1, unlocked: 1 });
  }, 120_000);

  it("flushes points before a vault raffle can be drawn, draws it, and delivers the prize once it has vested", async () => {
    const cache = { KEEPER_CACHE_FILE: join(local.dir, "cache.json") };
    await send("owner", d.vault, "Vault", "sendToRaffle", [1n]);
    const raffle = await struct<{ drawAfter: number }>(d.vaultRaffle, "VaultRaffle", "raffles", [1n]);

    // a keeper with a cache file: its first pass has nothing to flush and records that
    expect(calls((await keeper(cache)).report)).toEqual([]);

    // 30 minutes before the draw opens, new points are pending. The interval is set to a year so that
    // only the approaching draw, not the daily schedule, can be the reason for the flush.
    await warp(7 * DAY - 1_800 - 120);
    await trade("alice", 6n, parseEther("1"));
    expect(BigInt(raffle.drawAfter)).toBeGreaterThan((await test.getBlock()).timestamp);
    const before = await keeper({ ...cache, KEEPER_FLUSH_INTERVAL_SECONDS: String(365 * DAY) });
    expect(calls(before.report)).toEqual(["points.flushMany:confirmed"]);
    expect(before.report.tasks.find((t) => t.task === "points")!.metrics!.flushReason).toBe("pre-draw");
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.alice.address])).toBe(0n);
    expect((await struct<{ status: number }>(d.vaultRaffle, "VaultRaffle", "raffles", [1n])).status).toBe(1); // still Open

    // the announce period ends with points pending again: one pass flushes them and then draws
    await warp(1_800 + 120);
    await trade("bob", 7n, parseEther("1"));
    const total = await read<bigint>(d.points, "Points", "totalPoints");
    const drawn = await keeper(cache);
    expect(calls(drawn.report)).toEqual(["points.flushMany:confirmed", "vaultRaffle.draw:confirmed"]);
    expect(await read<bigint>(d.points, "Points", "totalPoints")).toBeGreaterThan(total);
    expect(await read<bigint>(d.points, "Points", "freezeCount")).toBe(1n);
    expect((await struct<{ status: number }>(d.vaultRaffle, "VaultRaffle", "raffles", [1n])).status).toBe(2); // Drawing

    // points credited during the draw cannot be activated: the keeper reports it and sends nothing
    await trade("bob", 8n, parseEther("1"));
    const frozen = await keeper(cache);
    expect(calls(frozen.report)).toEqual([]);
    expect(findings(frozen.report).some((f) => f.code === "points_frozen")).toBe(true);

    // the randomness arrives; the first registered holder owns point 0
    const requestId = await read<bigint>(d.vaultRaffle, "VaultRaffle", "currentRequest", [1n]);
    await send("alice", d.randomness!, "MockRandomness", "fulfill", [requestId, 0n]);
    const won = await struct<{ status: number; winner: Address }>(d.vaultRaffle, "VaultRaffle", "raffles", [1n]);
    expect(won.status).toBe(3); // Won
    const claimableAt = await read<bigint>(d.vaultRaffle, "VaultRaffle", "claimableAt", [1n]);
    expect(claimableAt).toBe((await test.getBlock()).timestamp + 30n * BigInt(DAY));

    // The prize vests for 30 days. No raffle is open and the cache says points were flushed today, so
    // the points credited during the draw wait for the daily schedule: a pass now does nothing.
    const vesting = await keeper(cache);
    expect(calls(vesting.report)).toEqual([]);
    expect(findings(vesting.report).some((f) => f.code === "prize_vesting")).toBe(true);
    expect(existsSync(cache.KEEPER_CACHE_FILE)).toBe(true);
    expect(vesting.report.exitCode).not.toBe(EXIT.failure);
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address])).toBeGreaterThan(0n);

    // a day later the points are activated; the prize is still vesting
    await warp(DAY);
    expect(calls((await keeper(cache)).report)).toEqual(["points.flushMany:confirmed"]);
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address])).toBe(0n);
    expect(await read<Address>(nft, "MockNFT", "ownerOf", [1n])).toBe(d.vaultRaffle);

    // one second before it vests: nothing; at claimableAt: delivered
    await warpTo(claimableAt - 2n);
    expect(calls((await keeper({ ...cache, ...only("vaultRaffle") })).report)).toEqual([]);
    await warpTo(claimableAt);
    const claimed = await keeper(cache);
    expect(calls(claimed.report)).toEqual(["vaultRaffle.claim:confirmed"]);
    expect(await read<Address>(nft, "MockNFT", "ownerOf", [1n])).toBe(won.winner);
    expect((await struct<{ status: number }>(d.vaultRaffle, "VaultRaffle", "raffles", [1n])).status).toBe(4); // Claimed
  });

  it("resets draws whose randomness never arrives, reports stuck rounds, and aborts only when opted in", async () => {
    for (let tokenId = 11n; tokenId <= 19n; tokenId++) await send("owner", nft, "MockNFT", "mint", [accounts.owner.address, tokenId]);
    // a new lottery round, a new ticket raffle, a second vault raffle and a bet: none will get an answer
    await send("alice", d.lottery, "Lottery", "buy", [nft, 5], parseEther("0.05"));
    await send("owner", d.ticketRaffle, "TicketRaffle", "create", [nft, 11n, parseEther("0.05"), 5, 40, BigInt(3 * DAY)]);
    await send("alice", d.ticketRaffle, "TicketRaffle", "buy", [2n, 5], parseEther("0.25"));
    await send("alice", d.games, "Games", "play", [nft, 5_000n], parseEther("0.01"));
    // the second vault raffle: the players' holding has served its 30-day lock, and anyone may send it on
    const released = await keeper(only("vault"));
    expect(calls(released.report)).toEqual(["vault.releaseToPlayers:confirmed"]);
    expect((await struct<{ status: number }>(d.vault, "Vault", "holdings", [5n])).status).toBe(4); // Released
    expect(await read<bigint>(d.vaultRaffle, "VaultRaffle", "raffleCount")).toBe(2n);
    expect((await struct<{ tokenId: bigint }>(d.vaultRaffle, "VaultRaffle", "raffles", [2n])).tokenId).toBe(203n);
    const status = async (to: Address, name: string, getter: string, id: bigint) => (await struct<{ status: number }>(to, name, getter, [id])).status;

    await warp(7 * DAY + 60);
    const requested = await keeper();
    expect(calls(requested.report).sort()).toEqual([
      "games.refund:confirmed",
      "lottery.draw:confirmed",
      "ticketRaffle.close:confirmed",
      "vaultRaffle.draw:confirmed",
    ]);

    // a day later no randomness has arrived: every draw is reset
    await warp(DAY + 60);
    const reset = await keeper();
    expect(calls(reset.report).sort()).toEqual(["lottery.resetDraw:confirmed", "ticketRaffle.resetDraw:confirmed", "vaultRaffle.resetDraw:confirmed"]);
    expect(await status(d.vaultRaffle, "VaultRaffle", "raffles", 2n)).toBe(1);
    expect(await read<bigint>(d.points, "Points", "freezeCount")).toBe(0n);

    // the next pass requests the lottery and ticket raffle draws again; the vault raffle has an hour's cooldown
    const again = await keeper();
    expect(calls(again.report).sort()).toEqual(["lottery.draw:confirmed", "ticketRaffle.close:confirmed"]);
    await warp(3_600 + 60);
    expect(calls((await keeper()).report)).toEqual(["vaultRaffle.draw:confirmed"]);

    // A week on, both are past their abort time with a dead draw. By default the keeper only reports.
    await warp(7 * DAY);
    const reported = await keeper({ KEEPER_TASK_VAULT_RAFFLE: "off" });
    expect(calls(reported.report)).toEqual([]);
    expect(findings(reported.report).map((f) => f.code).filter((c) => c.endsWith("_stuck")).sort()).toEqual(["raffle_stuck", "round_stuck"]);
    expect(reported.report.exitCode).toBe(EXIT.attention);
    expect(await status(d.lottery, "Lottery", "rounds", 2n)).toBe(2); // still Drawing

    const aborted = await keeper({ KEEPER_TASK_VAULT_RAFFLE: "off", KEEPER_LOTTERY_ABORT: "true", KEEPER_TICKET_RAFFLE_ABORT: "true" });
    expect(calls(aborted.report).sort()).toEqual(["lottery.abort:confirmed", "ticketRaffle.abort:confirmed"]);
    expect(await status(d.lottery, "Lottery", "rounds", 2n)).toBe(4); // Refunding
    expect(await status(d.ticketRaffle, "TicketRaffle", "raffles", 2n)).toBe(5); // Refunding

    // the vault raffle's second draw is also dead by now: reset it so points are not left frozen
    expect(calls((await keeper()).report)).toEqual(["vaultRaffle.resetDraw:confirmed"]);
  }, 60_000);

  it("splits a flush that does not fit the gas limit, and starts or restarts a vault auction only when opted in", async () => {
    const vaultOnly = { KEEPER_TASK_POINTS: "off", KEEPER_TASK_VAULT_RAFFLE: "off", KEEPER_TASK_MONITOR: "off", KEEPER_TASK_VAULT: "on" };
    // the daily floor sample comes with any pass after a sale; it is covered above
    const vaultCalls = (report: RunReport) => calls(report).filter((c) => c.startsWith("vault.") && !c.startsWith("vault.sampleFloor"));
    await send("owner", d.buybackEngine, "BuybackEngine", "sell", [nft, 13n, 0n]);
    const id = await read<bigint>(d.vault, "Vault", "holdingCount");
    expect(await read<boolean>(d.vault, "Vault", "isPlayersHolding", [id])).toBe(false);
    // governance is under the same weekly release cap as the draw: of so few holdings, one a week
    await send("owner", d.vault, "Vault", "governanceUnlock", [id]);
    await expect(send("owner", d.vault, "Vault", "governanceUnlock", [2n])).rejects.toThrow(/ReleaseCapReached/);
    await warp(30 * DAY + 60);

    // past the governance window: reported, not acted on
    const off = await keeper(vaultOnly);
    expect(vaultCalls(off.report)).toEqual([]);
    expect(findings(off.report).some((f) => f.code === "governance_window_passed")).toBe(true);

    // three sales at 1.3 ETH leave bob and the owner with pending points
    for (const tokenId of [14n, 15n, 16n]) await trade("bob", tokenId, parseEther("1.3"));

    // two accounts do not fit 100,000 gas in one flushMany (with the 30% margin), one does: the batch is split
    const split = await keeper({ KEEPER_TASK_VAULT: "off", KEEPER_TASK_VAULT_RAFFLE: "off", KEEPER_MAX_GAS_PER_TX: "100000", KEEPER_FLUSH_GAS_PER_ACCOUNT: "1" });
    expect(calls(split.report)).toEqual(["points.flushMany:confirmed", "points.flushMany:confirmed"]);
    expect(results(split.report).map((r) => (r.action.args[0] as unknown[]).length)).toEqual([1, 1]);
    expect(await read<bigint>(d.points, "Points", "pendingOf", [accounts.bob.address])).toBe(0n);

    const started = await keeper({ ...vaultOnly, KEEPER_VAULT_START_AUCTION: "true" });
    expect(vaultCalls(started.report)).toEqual(["vault.startAuction:confirmed"]);
    expect((await struct<{ status: number }>(d.vault, "Vault", "holdings", [id])).status).toBe(3); // Auction
    const first = await struct<{ startTime: number; startPrice: bigint; endPrice: bigint }>(d.vault, "Vault", "auctions", [id]);
    expect(first.startPrice).toBe(first.endPrice * 16n);

    // It is announced for a day, at its opening price, before anyone can buy. Until its price has reached the
    // reserve there is nothing to do, also not for a keeper that would restart it right away.
    const noDwell = { ...vaultOnly, KEEPER_VAULT_RESTART_AUCTION: "true", KEEPER_VAULT_RESTART_DWELL_SECONDS: "0" };
    expect(BigInt(first.startTime)).toBe((await local.now()) + BigInt(DAY));
    expect(await read<bigint>(d.vault, "Vault", "auctionPrice", [id])).toBe(first.startPrice);
    expect(calls((await keeper({ ...noDwell, KEEPER_VAULT_START_AUCTION: "true" })).report)).toEqual([]);

    // Four days after the opening the price has reached the reserve and nobody bought. There has been no sale
    // since, so the oracle has no fresh price: an auction does not need one.
    await warp(5 * DAY + 60);
    expect(await read<bigint>(d.vault, "Vault", "auctionPrice", [id])).toBe(first.endPrice);

    const noRestart = await keeper({ ...vaultOnly, KEEPER_VAULT_START_AUCTION: "true" });
    expect(vaultCalls(noRestart.report)).toEqual([]);
    expect(findings(noRestart.report).some((f) => f.code === "auction_at_reserve" && f.level === "warn")).toBe(true);

    // opted in, but buyers get three days at the reserve first
    const dwelling = await keeper({ ...vaultOnly, KEEPER_VAULT_RESTART_AUCTION: "true" });
    expect(vaultCalls(dwelling.report)).toEqual([]);

    // with no dwell of its own, the keeper still waits the day Vault.AUCTION_RESTART_DWELL requires
    expect(vaultCalls((await keeper(noDwell)).report)).toEqual([]);
    await warp(DAY);
    const restarted = await keeper(noDwell);
    expect(vaultCalls(restarted.report)).toEqual(["vault.startAuction:confirmed"]);
    const second = await struct<{ startTime: number }>(d.vault, "Vault", "auctions", [id]);
    expect(second.startTime).toBeGreaterThan(first.startTime);

    // the owner lets it go for a hundredth of an ETH instead: how far an exit auction falls is theirs to say
    await send("owner", d.vault, "Vault", "cancelAuction", [id]);
    await send("owner", d.vault, "Vault", "startExitAuction", [id, parseEther("0.01")]);
    await warp(16 * DAY);
    expect(await read<bigint>(d.vault, "Vault", "auctionPrice", [id])).toBe(parseEther("0.01"));
    const exit = await keeper(noDwell);
    expect(vaultCalls(exit.report)).toEqual([]);
    expect(findings(exit.report).some((f) => f.code === "auction_at_reserve" && f.level === "info" && f.message.includes("owner-priced"))).toBe(true);
  }, 60_000);

  it("replaces a transaction that is not mined in time", async () => {
    await send("alice", d.games, "Games", "play", [nft, 5_000n], parseEther("0.01"));
    await warp(DAY + 60);
    const pendingFromKeeper = async () => {
      const block = await test.getBlock({ blockTag: "pending", includeTransactions: true });
      return block.transactions.filter((tx) => tx.from.toLowerCase() === accounts.keeper.address.toLowerCase());
    };

    await test.setAutomine(false);
    try {
      const run = keeper({ ...only("games"), KEEPER_TX_TIMEOUT_SECONDS: "1" });
      // wait for the first transaction, then for the replacement that takes its place, then mine
      let original: Hex | null = null;
      for (let i = 0; i < 400; i++) {
        const [tx] = await pendingFromKeeper();
        if (tx && original === null) original = tx.hash;
        if (tx && original !== null && tx.hash !== original) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const [replacement] = await pendingFromKeeper();
      expect(original).not.toBeNull();
      expect(replacement!.hash).not.toBe(original);
      await test.mine({ blocks: 1 });

      const { report } = await run;
      expect(calls(report)).toEqual(["games.refund:confirmed"]);
      const [result] = results(report);
      expect(result!.replacements).toBeGreaterThanOrEqual(1);
      // exactly one of the attempts was mined: the keeper's nonce moved by one
      const mined = await test.getTransaction({ hash: result!.txHash! });
      expect(mined.value).toBe(0n);
      expect(await test.getTransactionReceipt({ hash: original! }).catch(() => null)).toBeNull();
    } finally {
      await test.setAutomine(true);
      await test.mine({ blocks: 1 });
    }
  }, 60_000);

  it("the command line prints JSON lines, a summary, and an exit code for cron", () => {
    const { run } = local;

    // no key: a dry run that says so, on both channels
    const dry = run(["once"], {});
    expect([EXIT.ok, EXIT.attention]).toContain(dry.status);
    expect(dry.stderr).toContain("DRY RUN: no private key configured");
    const lines = dry.stdout.trim().split("\n").map((line) => JSON.parse(line) as { event: string; level: string });
    expect(lines.some((l) => l.event === "dry_run")).toBe(true);
    expect(lines.some((l) => l.event === "monitor.collection")).toBe(true);
    expect(lines.at(-1)!.event).toBe("run_done");

    // with a key the output never contains it
    const withKey = run(["monitor"], { KEEPER_PRIVATE_KEY: KEYS.keeper, KEEPER_LOG_FORMAT: "json" });
    expect([EXIT.ok, EXIT.attention]).toContain(withKey.status);
    expect(withKey.stderr).toBe("");
    expect((withKey.stdout + withKey.stderr).toLowerCase()).not.toContain(KEYS.keeper.slice(2));
    expect(withKey.stdout).not.toContain('"event":"action"');

    // a wrong chain id is a start-up failure
    const wrong = run(["once"], { KEEPER_CHAIN_ID: "1", KEEPER_LOG_FORMAT: "text" });
    expect(wrong.status).toBe(EXIT.fatal);
    expect(wrong.stdout).toContain("fatal: the RPC endpoint is chain 31337");
    expect(run([], {}).status).toBe(EXIT.fatal);
  }, 60_000);

  it("copes with the state script/SeedLocal.s.sol leaves behind", async () => {
    const seeded = local.seed();
    const marketId = await read<bigint>(d.predictionMarket, "PredictionMarket", "marketCount");
    const raffleId = await read<bigint>(d.ticketRaffle, "TicketRaffle", "raffleCount");
    const roundId = await read<bigint>(d.lottery, "Lottery", "currentRoundOf", [seeded]);
    const budget = () => read<bigint>(d.treasury, "Treasury", "budgetOf", [seeded]);

    const healthy = (report: RunReport) => {
      expect(report.tasks.map((t) => t.error).filter(Boolean)).toEqual([]);
      expect(results(report).filter((r) => ["failed", "reverted", "pending"].includes(r.status))).toEqual([]);
    };
    // the seeded pledge gives all it gets to the floor, and 0.2 ETH have come in: that and no more reaches it
    const before = await budget();
    const { report: atOnce } = await keeper();
    healthy(atOnce);
    expect(calls(atOnce)).toContain("floorPledge.flush:confirmed");
    expect(await budget()).toBe(before + parseEther("0.2"));
    // and there is nothing left to do
    const { report: idle } = await keeper();
    healthy(idle);
    expect(calls(idle)).toEqual([]);

    // Eight days on, the seeded market has been waiting for a price for a week, longer than it has to before
    // it is void, the seeded raffle has sold two tickets of the five it needs, and the seeded lottery round
    // has ended.
    await warp(8 * DAY);
    const { report } = await keeper();
    healthy(report);
    const done = results(report).filter((r) => r.status === "confirmed").map((r) => `${r.action.contract}.${r.action.functionName}(${r.action.args.join(",")})`);
    expect(done).toContain(`predictionMarket.resolve(${marketId})`);
    expect(done).toContain(`ticketRaffle.close(${raffleId})`);
    expect(done).toContain(`lottery.draw(${roundId})`);
    expect((await struct<{ outcome: number }>(d.predictionMarket, "PredictionMarket", "markets", [marketId])).outcome).toBe(3); // Void
    expect((await struct<{ status: number }>(d.ticketRaffle, "TicketRaffle", "raffles", [raffleId])).status).toBe(5); // Refunding
    // the monitor found the seeded collection from the engine's events
    expect(report.tasks.find((t) => t.task === "monitor")!.summary!.some((line) => line.startsWith(seeded))).toBe(true);
  }, 120_000);

  it("never sent anything but allowlisted, value-free calls from the keeper's address", async () => {
    const targets = new Set(
      [d.predictionMarket, d.points, d.vaultRaffle, d.lottery, d.ticketRaffle, d.games, d.vault].map((a) => a.toLowerCase()),
    );
    const selectors = new Set<string>(Object.values(ALLOWED_SELECTORS).flatMap((of) => Object.values(of)));
    const sent = await local.sentByKeeper();
    for (const tx of sent) {
      expect(tx.value).toBe(0n);
      expect(selectors.has(tx.input.slice(0, 10))).toBe(true);
      // the only address that is not in the deployment file is that of the seeded pledge
      const isPledge = await read<boolean>(d.floorPledgeFactory, "FloorPledgeFactory", "isPledge", [tx.to]);
      expect(targets.has(tx.to!.toLowerCase()) || isPledge, `sent to ${tx.to}`).toBe(true);
    }
    expect(sent.length).toBeGreaterThanOrEqual(25);
  });
});
