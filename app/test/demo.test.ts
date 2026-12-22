// The demo simulator must follow the contracts' rules, through the same maths module as the live path.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseEther } from "viem";
import { DEMO_CLIENT, DEMO_COLLECTION, DEMO_DEPLOYMENT as d, DEMO_USER, PLEDGE_NOTICE, demoBidClimbs, demoBidFills, demoNow, demoOutsideSales, demoOwnedTokens, demoReads, demoWrite, resetDemo } from "../src/demo/sim";
import { claimRaffleCall, releaseToPlayersCall, requestUnlockRoundCall, sampleFloorCall } from "../src/lib/calls";
import { sampledToday } from "../src/lib/reads";
import { afterSale, drawChanceBps, ENGINE, requiredFloor, requiredFloorBps, VAULT } from "../src/viz/curves";
import { buyCall, startAuctionCall, unlockCall, buyLotteryTicketsCall, claimMarketCall, createMarketCall, drawRaffleCall, placeBetCall, playCall, resolveMarketCall, sellCall, spinCall, acceptOfferCall, flushPointsCall } from "../src/lib/calls";
import { configureBidCall, createPledgeCall, depositCall, flushPledgeCall, lockPledgeCall, sellBySendingCall, setMinReserveCall, setPledgeCall } from "../src/lib/calls";
import { diceQuote, recomputeBet, slotsExposure, gameExposure } from "../src/lib/gameMath";
import { maxGameWager, readFloorBid, readGames, readOverview, readOwnedTokens, readPledges, readSale, readUserBets } from "../src/lib/reads";

const ETH = parseEther("1");
const DAY = 86_400;

/** Send a transaction to the simulator and let its fake timers run: throws what the demo refuses. */
const write = async (call: Parameters<typeof demoWrite>[0]) => {
  const outcome = demoWrite(call).then(
    () => undefined,
    (error: Error) => error,
  );
  await vi.advanceTimersByTimeAsync(400);
  const error = await outcome;
  if (error) throw error;
};
/** Simulated seconds as fake-timer milliseconds (the demo runs 600 times faster). */
const sim = (seconds: number) => vi.advanceTimersByTimeAsync(Math.ceil((seconds * 1000) / 600));

describe("demo simulator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetDemo({ outsideSales: false }); // no royalties arriving in the middle of the sums below
  });

  it("keeps the other traders' offers standing as demo time runs on", async () => {
    // ten demo days: the seeded offers (five and seven days) would both have expired
    await vi.advanceTimersByTimeAsync(((10 * DAY) / 600) * 1000);
    const { offers } = demoReads.openOffers();
    const nowSec = demoNow();
    expect(offers.length).toBeGreaterThanOrEqual(2);
    for (const offer of offers) {
      expect(offer.expiry).toBeGreaterThan(nowSec); // none shows as expired
    }
  });

  it("is reached through the ordinary read functions", async () => {
    const games = await readGames(DEMO_CLIENT, d, DEMO_COLLECTION);
    expect(games).toMatchObject({ bankroll: 50n * ETH, edgeBps: 200n, maxExposureBps: 100n, maxTotalExposureBps: 2_000n });
    expect((await readOverview(DEMO_CLIENT, d, DEMO_COLLECTION)).floorBid.budget).toBe(5n * ETH);
  });

  it("settles dice and slots with the shared maths, and keeps the money accounted for", async () => {
    const wager = parseEther("0.01");
    for (const call of [playCall(d, DEMO_COLLECTION, 5_000, wager), spinCall(d, DEMO_COLLECTION, wager), playCall(d, DEMO_COLLECTION, 9_500, wager), spinCall(d, DEMO_COLLECTION, wager)]) {
      const before = { balance: demoReads.balance(), games: demoReads.games(), budget: demoReads.floorBid().budget };
      await write(call);
      const pending = (await readUserBets(DEMO_CLIENT, d, d.owner, 0))[0];
      expect(pending.status).toBe("pending");
      const exposure = pending.kind === "slots" ? slotsExposure(wager, 200n) : gameExposure(wager, pending.chanceBps, 200n);
      expect(demoReads.games().reserved).toBe(exposure);
      expect(demoReads.balance()).toBe(before.balance - wager);

      await vi.advanceTimersByTimeAsync(2_000);
      const bet = demoReads.userBets()[0];
      expect(bet.roll).toBeGreaterThanOrEqual(0);
      const expected = recomputeBet({ wager, edgeBps: 200n, chanceBps: bet.chanceBps, roll: bet.roll! });
      expect(bet).toMatchObject({ payout: expected.payout, fee: expected.fee, status: expected.payout > 0n ? "won" : "lost" });
      expect(demoReads.balance()).toBe(before.balance - wager + expected.payout);
      // every wei is the player's, the house's, the buyback budget's or the project's share: the
      // bankroll keeps half of the edge, the other half is a fee of which the project gets a tenth
      const kept = expected.fee / 2n;
      const toTreasury = expected.fee - kept;
      expect(demoReads.games().reserved).toBe(0n);
      expect(demoReads.games().bankroll).toBe(before.games.bankroll + expected.stake - expected.payout + kept);
      expect(demoReads.floorBid().budget).toBe(before.budget + toTreasury - toTreasury / 10n);
      // the Verify view works on demo bets too
      expect(demoReads.betProof(bet.requestId)).toMatchObject({ roll: bet.roll, paidPayout: expected.payout, edgeBps: 200n });
    }
  });

  it("quotes dice like Games.quote", () => {
    expect(demoReads.gameQuote(ETH, 5_000)).toEqual({ payout: parseEther("1.96"), fee: parseEther("0.02") });
    expect(diceQuote(parseEther("0.1"), 100, 200n)).toEqual({ payout: parseEther("9.8"), fee: parseEther("0.002") });
  });

  it("refuses what the contracts refuse, in plain words", async () => {
    await expect(write(playCall(d, DEMO_COLLECTION, 5_000, 5n * ETH))).rejects.toThrow(/largest wager is 0\.5 ETH/);
    // a wager within the cap can still put too much of the bankroll at risk
    await expect(write(playCall(d, DEMO_COLLECTION, 100, parseEther("0.4")))).rejects.toThrow(/limit per bet is 0\.5 ETH/);
    await expect(write(spinCall(d, DEMO_COLLECTION, 1n))).rejects.toThrow(/minimum bet/);
    await expect(write(sellCall(d, DEMO_COLLECTION, 99n, 0n))).rejects.toThrow(/do not own token #99/);
    await expect(write(buyLotteryTicketsCall(d, DEMO_COLLECTION, 2, parseEther("0.02")))).rejects.toThrow(/exactly 0\.02 ETH/);
  });

  it("runs the flywheel: a sale pays a fee into the budget, the bid buys a token into the vault", async () => {
    const start = demoReads.overview();
    await write(acceptOfferCall(d, 1n, 1n, 0n)); // sell token 1 into the 1 ETH collection offer
    // 2% fee: a tenth to the project, the rest to the budget. The fee is credited once: the seller
    // gets the points for half of what reached the budget, the buyer for the rest. Pending until activated.
    expect(demoReads.floorBid().budget).toBe(start.floorBid.budget + parseEther("0.018"));
    expect(demoReads.points()).toEqual({ active: 0n, pending: parseEther("22.5") });
    expect(demoReads.overview().totalPoints).toBe(start.totalPoints! + parseEther("22.5"));
    await write(flushPointsCall(d, d.owner));
    expect(demoReads.points()).toEqual({ active: parseEther("22.5"), pending: 0n });

    const bid = demoReads.floorBid().currentBid;
    const balance = demoReads.balance();
    await write(sellCall(d, DEMO_COLLECTION, 2n, 0n));
    const paid = demoReads.balance() - balance;
    expect(paid).toBeGreaterThanOrEqual(bid);
    // the climb goes on one step (15% in the demo, the AddCollection default) below the sale
    expect(demoReads.floorBid()).toMatchObject({ basePrice: (paid * 8_500n) / 10_000n, fromPrice: (paid * 8_500n) / 10_000n });
    const vault = demoReads.holdings().holdings;
    expect(vault[0]).toMatchObject({ tokenId: 2n, purchasePrice: paid, status: 1, players: false, picked: false, canUnlock: false });
    // a holding takes no part in the unlock draw for its first 90 days
    expect(vault[0].lockedUntil - vault[0].acquiredAt).toBe(90 * 86_400);
  });

  it("lottery: exact payment, tickets counted, draw pays the pot less 5%", async () => {
    await write(buyLotteryTicketsCall(d, DEMO_COLLECTION, 3, parseEther("0.01")));
    const round = demoReads.lottery().current!;
    expect(round).toMatchObject({ ticketsSold: 15, userTickets: 3, pot: parseEther("0.15"), prize: parseEther("0.1425"), feeBps: 500 });
  });

  /** Three sales, each after the bid has climbed for almost three simulated days, leave a thin budget. */
  const thinBudget = async () => {
    for (const token of demoOwnedTokens().slice(0, 3)) {
      await vi.advanceTimersByTimeAsync(400_000);
      await write(sellCall(d, DEMO_COLLECTION, token, 0n));
    }
    await vi.advanceTimersByTimeAsync(400_000);
  };

  it("floor bid: the bid is the curve limited by the budget", async () => {
    await thinBudget();
    const bid = await readFloorBid(DEMO_CLIENT, d, DEMO_COLLECTION);
    expect(bid.budget).toBeGreaterThan(0n);
    expect(bid.budget).toBeLessThan(bid.curvePrice);
    expect(bid.currentBid).toBe(bid.budget);
    expect(bid.isFillable).toBe(true);

    const [token] = demoOwnedTokens();
    const before = demoReads.balance();
    await write(sellCall(d, DEMO_COLLECTION, token, 0n));
    // the seller is paid what the budget holds, not what the curve says
    expect(demoReads.balance() - before).toBe(bid.budget);
    // the next climb is one step below the sale (the sale was above the old base less three steps)
    expect(demoReads.floorBid()).toMatchObject(afterSale(bid.budget, bid.basePrice, 1_500));
    expect(demoReads.floorBid().basePrice).toBe((bid.budget * 8_500n) / 10_000n);
    expect(demoBidFills().at(-1)).toMatchObject({ price: bid.budget, tokenId: token });

    // nothing left: the bid is zero and a sale is refused
    expect(demoReads.floorBid()).toMatchObject({ budget: 0n, currentBid: 0n, isFillable: false });
    await expect(write(sellCall(d, DEMO_COLLECTION, demoOwnedTokens()[0], 0n))).rejects.toThrow(/nothing to bid with/);
  });

  it("floor bid: money that reaches an empty or thin budget never makes the bid jump", async () => {
    await thinBudget();
    const stale = demoReads.floorBid();
    expect(stale.budget).toBeLessThan(stale.curvePrice);
    const climbs = demoBidClimbs().length;

    // auction proceeds arrive in a lump: the bid was the budget, and it climbs on from there
    const auction = demoReads.holdings().holdings.find((h) => h.auction)!;
    await write(buyCall(d, auction.id, auction.auction!.currentPrice));
    const fresh = demoReads.floorBid();
    expect(fresh.budget).toBeGreaterThan(stale.budget + parseEther("1"));
    expect(demoBidClimbs()).toHaveLength(climbs + 1);
    expect(demoBidClimbs().at(-1)!.end).toEqual({ time: fresh.lastReset, kind: "money" });
    expect(fresh.fromPrice).toBe(stale.budget);
    expect(fresh.basePrice).toBe(stale.budget > stale.basePrice ? stale.budget : stale.basePrice);
    expect(fresh.currentBid).toBeGreaterThanOrEqual(stale.currentBid);
    expect(fresh.currentBid).toBeLessThan((stale.currentBid * 102n) / 100n);

    // a budget that already covers the climb grows without touching it
    await write(spinCall(d, DEMO_COLLECTION, parseEther("0.01")));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(demoBidClimbs()).toHaveLength(climbs + 1);
  });

  it("floor bid: out of money is no bid, and the next money starts it from almost nothing", async () => {
    await thinBudget();
    await write(sellCall(d, DEMO_COLLECTION, demoOwnedTokens()[0], 0n)); // empties the budget
    await sim(3 * DAY);
    expect(demoReads.floorBid()).toMatchObject({ budget: 0n, currentBid: 0n, isFillable: false });

    await write(depositCall(d, DEMO_COLLECTION, 2n * ETH));
    const bid = demoReads.floorBid();
    expect(bid).toMatchObject({ budget: 2n * ETH, fromPrice: ENGINE.MIN_PRICE, isFillable: true });
    expect(bid.currentBid).toBeLessThan(ENGINE.MIN_PRICE * 2n);
    // it doubles every six hours and is back at its base within a few days
    await sim(6 * 3_600);
    expect(demoReads.floorBid().currentBid).toBeGreaterThanOrEqual(ENGINE.MIN_PRICE * 2n);
    await sim(4 * DAY);
    expect(demoReads.floorBid().currentBid).toBeGreaterThanOrEqual(bid.basePrice);
  });

  it("floor bid: new terms never raise it, lowering it starts it from the bottom, and a pause stops it", async () => {
    const standing = demoReads.floorBid();
    const terms = { maxPrice: 6n * ETH, growthBpsPerDay: 1_000, stepDownBps: 1_500 };
    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: 4n * ETH }));
    const raised = demoReads.floorBid();
    expect(raised.basePrice).toBe(4n * ETH);
    expect(raised.currentBid).toBeGreaterThanOrEqual(standing.currentBid);
    expect(raised.currentBid).toBeLessThan((standing.currentBid * 102n) / 100n);
    expect(demoBidClimbs().at(-1)!.end.kind).toBe("terms");

    // a drop after a sale that is smaller than before is a way to be paid more for the next token
    const state = demoReads.floorBid().currentBid;
    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: 4n * ETH, stepDownBps: 1_600 }));
    expect(demoReads.floorBid().currentBid).toBeGreaterThanOrEqual(state);
    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: 4n * ETH }));
    expect(demoReads.floorBid().fromPrice).toBe(ENGINE.MIN_PRICE);
    // and so is a base below the bid a way to dip it
    await sim(4 * DAY);
    expect(demoReads.floorBid().currentBid).toBeGreaterThan(parseEther("0.2"));
    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: parseEther("0.2") }));
    expect(demoReads.floorBid().fromPrice).toBe(ENGINE.MIN_PRICE);

    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: parseEther("0.2") }, false));
    expect(demoReads.floorBid()).toMatchObject({ active: false, currentBid: 0n, isFillable: false });
    await expect(write(sellCall(d, DEMO_COLLECTION, 1n, 0n))).rejects.toThrow(/not active/);
    // opened again, it starts from almost nothing: pausing is not a way to set a price
    await write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: 4n * ETH }));
    expect(demoReads.floorBid().fromPrice).toBe(ENGINE.MIN_PRICE);

    await expect(write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: ENGINE.MIN_PRICE - 1n }))).rejects.toThrow(/Invalid bid/);
    await expect(write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: 7n * ETH }))).rejects.toThrow(/Invalid bid/);
    await expect(write(configureBidCall(d, DEMO_COLLECTION, { ...terms, basePrice: ETH, stepDownBps: 5_001 }))).rejects.toThrow(/Invalid bid/);
  });

  it("selling by sending: one transaction, with the lowest accepted price attached", async () => {
    expect(await readOwnedTokens(DEMO_CLIENT, DEMO_COLLECTION, DEMO_USER)).toEqual([1n, 2n, 3n, 4n, 5n, 6n]);
    expect(await readSale(DEMO_CLIENT, d, DEMO_COLLECTION, DEMO_USER, 3n)).toMatchObject({ owned: true, route: "send" });
    const bid = demoReads.floorBid().currentBid;
    await expect(write(sellBySendingCall(d, DEMO_COLLECTION, DEMO_USER, 3n, 2n * bid))).rejects.toThrow(/below your minimum/);
    const before = demoReads.balance();
    await write(sellBySendingCall(d, DEMO_COLLECTION, DEMO_USER, 3n, bid));
    expect(demoReads.balance() - before).toBeGreaterThanOrEqual(bid);
    expect(await readOwnedTokens(DEMO_CLIENT, DEMO_COLLECTION, DEMO_USER)).toEqual([1n, 2n, 4n, 5n, 6n]);
    // a token sent without a price would be a gift; the engine refuses it, and so does the demo
    await expect(write({ ...sellBySendingCall(d, DEMO_COLLECTION, DEMO_USER, 4n, bid), args: [DEMO_USER, d.buybackEngine, 4n, "0x"] })).rejects.toThrow(/must carry the lowest price/);
  });

  it("games: a wager is capped against the bankroll as well as by exposure", async () => {
    const games = demoReads.games();
    expect(games).toMatchObject({ maxWagerBps: 100n, bankrollShareBps: 5_000n });
    // at a 95% chance the exposure cap alone would allow a wager of several times the bankroll's 1%
    expect(maxGameWager({ ...games, maxWagerBps: undefined }, 9_500)!).toBeGreaterThan(parseEther("0.5"));
    expect(maxGameWager(games, 9_500)).toBe(parseEther("0.5"));
    await expect(write(playCall(d, DEMO_COLLECTION, 9_500, parseEther("0.6")))).rejects.toThrow(/largest wager is 0\.5 ETH/);
    await write(playCall(d, DEMO_COLLECTION, 9_500, parseEther("0.5")));
  });

  it("predictions: a short betting window, a fresh start price, a dead band and points credited once", async () => {
    const DAY = 86_400;
    expect(demoReads.markets()).toMatchObject({ deadBandBps: 200n, maxStartPriceAge: 3_600 });
    // betting may last at most a tenth of the market's life
    await expect(write(createMarketCall(d, DEMO_COLLECTION, BigInt(DAY), BigInt(5 * DAY)))).rejects.toThrow(/ten times as long/);
    await write(createMarketCall(d, DEMO_COLLECTION, 3_600n, 36_000n));
    const market = demoReads.markets().markets[0];
    expect(market).toMatchObject({ deadBandBps: 200n, outcome: 0 });
    expect(market.closeTime - (market.resolveTime - 36_000)).toBe(3_600);
    // the seeded market follows the same rule: its betting period is a tenth of its life
    const seeded = demoReads.markets().markets[1];
    expect(seeded.resolveTime - seeded.closeTime).toBe(9 * (DAY / 3));

    // bet on both sides of the seeded market, let it resolve, and claim
    await write(placeBetCall(d, seeded.id, true, parseEther("0.1")));
    await write(placeBetCall(d, seeded.id, false, parseEther("0.1")));
    await vi.advanceTimersByTimeAsync(((10 * DAY) / 3 / 600 + 2) * 1_000);
    await write(resolveMarketCall(d, seeded.id));
    const resolved = demoReads.markets().markets.find((m) => m.id === seeded.id)!;
    const end = (await readOverview(DEMO_CLIENT, d, DEMO_COLLECTION)).pushFloor!;
    const endPrice = end.ok ? end.price : 0n;
    const move = endPrice > resolved.startPrice ? endPrice - resolved.startPrice : resolved.startPrice - endPrice;
    const inBand = move * 10_000n < resolved.startPrice * 200n;
    expect(resolved.outcome).toBe(inBand ? 3 : endPrice > resolved.startPrice ? 1 : 2);

    const before = { balance: demoReads.balance(), points: demoReads.points().pending, budget: demoReads.floorBid().budget };
    await write(claimMarketCall(d, seeded.id));
    if (resolved.outcome === 3) {
      expect(demoReads.balance()).toBe(before.balance + parseEther("0.2"));
      expect(demoReads.points().pending).toBe(before.points);
    } else {
      const [winPool, losePool] = resolved.outcome === 1 ? [resolved.higherPool, resolved.lowerPool] : [resolved.lowerPool, resolved.higherPool];
      const profit = (parseEther("0.1") * losePool) / winPool;
      const fee = (profit * 300n) / 10_000n;
      expect(demoReads.balance()).toBe(before.balance + parseEther("0.1") + profit - fee);
      const toBudget = fee - fee / 10n;
      expect(demoReads.floorBid().budget).toBe(before.budget + toBudget);
      // (the winner's fee + the fee the losing stake funded) / 2, scaled to what reached the budget
      const pointsFee = (((fee + (parseEther("0.1") * 300n) / 10_000n) / 2n) * toBudget) / fee;
      expect(demoReads.points().pending).toBe(before.points + pointsFee * 2_500n);
    }
  });

  it("vault raffle: no draw below the minimum of activated points", async () => {
    expect(demoReads.raffles().minPointsToDraw).toBe(parseEther("100"));
    // each raffle also needs 10,000 activated points per wei the vault paid for its prize: 5,500 for 0.55 ETH
    expect(demoReads.raffles().pointsPerPrizeWei).toBe(10_000n);
    expect(demoReads.raffles().raffles.find((r) => r.id === 2n)!.minPointsRequired).toBe(parseEther("5500"));
    await expect(write(drawRaffleCall(d, 2n))).rejects.toThrow(/announce period/);
    await vi.advanceTimersByTimeAsync(40_000);
    await write(drawRaffleCall(d, 2n)); // 6,000 points are activated in the demo, above what it needs
    expect(demoReads.raffles().raffles[0].status).toBe(2);
    await vi.advanceTimersByTimeAsync(3_000);
    // the winner is drawn, and the prize vests for 30 days before anyone can deliver it
    const won = demoReads.raffles().raffles[0];
    expect(won).toMatchObject({ id: 2n, status: 3 });
    expect(won.claimableAt - demoReads.chainTime()).toBeGreaterThan(30 * DAY - 600);
    await expect(write(claimRaffleCall(d, 2n))).rejects.toThrow(/Too early: possible from/);
  });

  it("vault: an unsold auction can be restarted once its price sits at the reserve, and a locked holding stays locked", async () => {
    const before = demoReads.holdings().holdings.find((h) => h.auction)!;
    await expect(write(startAuctionCall(d, before.id))).rejects.toThrow(/rested at the reserve for a day/);
    await vi.advanceTimersByTimeAsync(100_000); // the seeded auction reaches its reserve half a simulated day in...
    expect(demoReads.holdings().holdings.find((h) => h.id === before.id)!.auction).toMatchObject({ atReserve: true });
    // ...and has to rest there for a day before anyone can restart it (Vault.AUCTION_RESTART_DWELL)
    await expect(write(startAuctionCall(d, before.id))).rejects.toThrow(/rested at the reserve for a day/);
    expect(demoReads.holdings().auctionRestartDwell).toBe(86_400);
    await vi.advanceTimersByTimeAsync(120_000);
    await write(startAuctionCall(d, before.id));
    const after = demoReads.holdings().holdings.find((h) => h.id === before.id)!.auction!;
    // the floor is 1 ETH and the vault paid 0.8: the reserve is 130% of that, and it opens at 16 times it
    expect(after).toMatchObject({ endPrice: parseEther("1.04"), startPrice: parseEther("16.64"), atReserve: false });
    // announced a day ahead (Vault.AUCTION_NOTICE): until then the price stands and nobody can buy
    expect(after.startTime - demoReads.chainTime()).toBeGreaterThan(VAULT.AUCTION_NOTICE - 600);
    expect(after.currentPrice).toBe(after.startPrice);
    await expect(write(buyCall(d, before.id, after.startPrice))).rejects.toThrow(/Too early: possible from/);
    // the project can name a lowest price of its own: it counts from the next auction on
    expect(demoReads.floorBid().minReserve).toBe(0n);
    await write(setMinReserveCall(d, DEMO_COLLECTION, 2n * ETH));
    expect(demoReads.floorBid().minReserve).toBe(2n * ETH);
    expect(demoReads.holdings().holdings.find((h) => h.id === before.id)!.auction).toMatchObject({ endPrice: parseEther("1.04") });
    await vi.advanceTimersByTimeAsync(1_000_000);
    await write(startAuctionCall(d, before.id));
    expect(demoReads.holdings().holdings.find((h) => h.id === before.id)!.auction).toMatchObject({ endPrice: 2n * ETH, startPrice: 32n * ETH });
    // a holding today's draw did not pick stays locked
    const locked = demoReads.holdings().holdings.find((h) => h.status === 1 && !h.players && !h.picked)!;
    await expect(write(unlockCall(d, locked.id))).rejects.toThrow(/Unlock conditions are not met/);
  });

  describe("vault: the moving lock", () => {
    const vault = () => demoReads.holdings();
    const holding = (id: bigint) => vault().holdings.find((h) => h.id === id)!;
    const collection = () => vault().collections[DEMO_COLLECTION.toLowerCase()];

    it("starts with a month of floor samples and this morning's draw, which picked an old holding that the floor and the cap allow", () => {
      const v = vault();
      expect(v.playersShareBps).toBe(2_000);
      expect(v.draw).toMatchObject({ pending: false, requestId: 1n });
      expect(v.draw.seedArrivedAt).toBeLessThan(demoReads.chainTime());
      // 29 daily samples: a usable median (it needs 15 in the last 30 days)
      expect(collection()).toMatchObject({ samples: 29, allowance: 1, held: 8, window: { start: 0, cap: 0, used: 0 } });
      expect(collection().median).toBeGreaterThan(parseEther("0.9"));
      expect(sampledToday(collection(), demoReads.chainTime())).toBe(false);
      // holding #2 is 340 days old: picked, and the median is above the ~102.7% of its price it needs
      expect(holding(2n)).toMatchObject({ status: 1, picked: true, canUnlock: true, players: false });
      const age = v.draw.seedRequestedAt - holding(2n).acquiredAt;
      expect(requiredFloorBps(age)).toBe(10_274);
      expect(drawChanceBps(age)).toBe(458);
      // #3 was bought high: not picked, and the median is below what it needs anyway
      expect(holding(3n)).toMatchObject({ picked: false, canUnlock: false });
      expect(collection().median!).toBeLessThan(requiredFloor(holding(3n).purchasePrice, age));
      // #7 joins the draw in two days; #10 is set aside for players and goes to the raffle in under a day
      expect(holding(7n).lockedUntil - demoReads.chainTime()).toBe(2 * DAY);
      expect(holding(10n)).toMatchObject({ players: true, status: 1 });
      expect(holding(10n).lockedUntil - holding(10n).acquiredAt).toBe(30 * DAY);
    });

    it("unlock: anyone, while today's result lasts, within the weekly cap", async () => {
      await write(unlockCall(d, 2n));
      expect(holding(2n)).toMatchObject({ status: 2, canUnlock: false });
      // the first unlock opens a weekly window: 5% of 8 held, at least one, and it is used
      expect(collection()).toMatchObject({ allowance: 0, window: { cap: 1, used: 1 } });
      await expect(write(unlockCall(d, 2n))).rejects.toThrow(/Unlock conditions are not met/);
      await expect(write(unlockCall(d, 6n))).rejects.toThrow(/Unlock conditions are not met/);
    });

    it("the floor sample and the draw: once a day each, anyone, or the keeper later in the day", async () => {
      await write(sampleFloorCall(d, DEMO_COLLECTION));
      expect(collection().samples).toBe(30);
      expect(sampledToday(collection(), demoReads.chainTime())).toBe(true);
      await expect(write(sampleFloorCall(d, DEMO_COLLECTION))).rejects.toThrow(/already been taken/);
      // the next draw can be requested a day after this morning's
      const nextAt = vault().draw.requestedAt + DAY;
      await expect(write(requestUnlockRoundCall(d))).rejects.toThrow(/Too early: possible from/);
      await sim(nextAt - demoReads.chainTime());
      await write(requestUnlockRoundCall(d));
      expect(vault().draw).toMatchObject({ pending: true, requestId: 2n });
      await expect(write(requestUnlockRoundCall(d))).rejects.toThrow(/waiting for its random number/);
      await sim(700); // the simulated provider answers
      const draw = vault().draw;
      expect(draw).toMatchObject({ pending: false, seedRequestedAt: draw.requestedAt });
      expect(draw.seedArrivedAt).toBe(draw.requestedAt + 600);
      // holding #2 was not unlocked yesterday, so the keeper did it before the result expired
      expect(holding(2n).status).toBe(2);
      // a week later the keeper has sampled every day and requested every draw
      await sim(7 * DAY);
      expect(collection().samples).toBe(37);
      expect(vault().draw.requestId).toBe(8n);
      expect(demoReads.activity().some((a) => /unlock draw picked/.test(a.text))).toBe(true);
    });

    it("the players' share: one purchase in five, locked 30 days, then to the vault raffle", async () => {
      await expect(write(releaseToPlayersCall(d, 10n))).rejects.toThrow(/Too early: possible from/);
      await expect(write(releaseToPlayersCall(d, 9n))).rejects.toThrow(/not set aside for players/);
      await sim(holding(10n).lockedUntil - demoReads.chainTime());
      await write(releaseToPlayersCall(d, 10n));
      expect(holding(10n).status).toBe(4);
      const opened = demoReads.raffles().raffles[0];
      // its 0.92 ETH prize needs 9,200 activated points: more than the demo's 6,000, so no draw yet
      expect(opened).toMatchObject({ id: 3n, tokenId: 24n, status: 1, claimableAt: 0, minPointsRequired: parseEther("9200") });
      expect(opened.drawAfter - demoReads.chainTime()).toBeGreaterThan(7 * DAY - 60);
      await sim(opened.drawAfter - demoReads.chainTime());
      await expect(write(drawRaffleCall(d, 3n))).rejects.toThrow(/Only 6000 points are activated; a draw needs at least 9200/);
      // the next five purchases: the fifth is set aside for players (ten seeded, so it is #15)
      for (const token of [1n, 2n, 3n, 4n, 5n]) await write(sellCall(d, DEMO_COLLECTION, token, 0n));
      const bought = vault().holdings.slice(0, 5);
      expect(bought.map((h) => [h.id, h.players])).toEqual([[15n, true], [14n, false], [13n, false], [12n, false], [11n, false]]);
      expect(bought[0].lockedUntil - bought[0].acquiredAt).toBe(30 * DAY);
      expect(bought[1].lockedUntil - bought[1].acquiredAt).toBe(90 * DAY);
      // a players' holding never unlocks by the draw
      await expect(write(unlockCall(d, 15n))).rejects.toThrow(/Unlock conditions are not met/);
    });

    it("a won prize vests for 30 days", async () => {
      const won = demoReads.raffles().raffles.find((r) => r.id === 1n)!;
      expect(won.status).toBe(3);
      await expect(write(claimRaffleCall(d, 1n))).rejects.toThrow(/Too early: possible from/);
      await sim(won.claimableAt - demoReads.chainTime());
      await write(claimRaffleCall(d, 1n));
      expect(demoReads.raffles().raffles.find((r) => r.id === 1n)!.status).toBe(4);
    });
  });
});

describe("pledges in the demo", () => {
  const own = () => demoReads.pledges().pledges.find((p) => p.receivesRoyalty)!;

  describe("with nothing sold elsewhere", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      resetDemo({ outsideSales: false });
    });

    it("splits what arrived, the pledged share to the budget and the rest to the project", async () => {
      const seen = await readPledges(DEMO_CLIENT, d, DEMO_COLLECTION, DEMO_USER);
      expect(seen).toMatchObject({ count: 2, collectionOwner: DEMO_USER, userIsSteward: true });
      const before = { pledge: own(), budget: demoReads.floorBid().budget, balance: demoReads.balance() };
      expect(before.pledge).toMatchObject({ bps: 5_000, waiting: { toFloor: parseEther("0.092"), toProject: parseEther("0.092") } });
      await write(flushPledgeCall(before.pledge.address));
      expect(demoReads.floorBid().budget).toBe(before.budget + parseEther("0.092"));
      expect(demoReads.balance()).toBe(before.balance + parseEther("0.092"));
      expect(own()).toMatchObject({ totalToFloor: parseEther("6.492"), totalToProject: parseEther("6.492"), waiting: { toFloor: 0n, toProject: 0n } });
      expect(demoReads.activity()[0]).toMatchObject({ module: "Pledge", route: "/pledge" });
    });

    it("a higher share applies at once; a lower one after 30 days, with the first split after that", async () => {
      const { address } = own();
      await write(setPledgeCall(address, 7_500));
      expect(own()).toMatchObject({ bps: 7_500, next: undefined });
      // what had arrived was split under the share it arrived under
      expect(own().totalToFloor).toBe(parseEther("6.492"));

      await write(setPledgeCall(address, 1_000));
      expect(own()).toMatchObject({ bps: 7_500, next: { bps: 1_000 } });
      expect(own().next!.at - demoNow()).toBeGreaterThan(PLEDGE_NOTICE - 600);
      await write(flushPledgeCall(address));
      expect(own().bps).toBe(7_500);
      await sim(PLEDGE_NOTICE);
      expect(own().bps).toBe(7_500); // the notice is over, and the next split still goes by the old share
      await write(flushPledgeCall(address));
      expect(own()).toMatchObject({ bps: 1_000, next: undefined });
    });

    it("a locked share cannot be lowered, a lock takes back an announced lowering and never gets shorter", async () => {
      const { address } = own();
      await write(setPledgeCall(address, 1_000));
      const until = demoNow() + 365 * DAY;
      await write(lockPledgeCall(address, until));
      expect(own()).toMatchObject({ bps: 5_000, next: undefined, lockedUntil: until });
      await expect(write(setPledgeCall(address, 4_000))).rejects.toThrow(/locked/);
      await expect(write(lockPledgeCall(address, until - DAY))).rejects.toThrow(/never shortened/);
      await write(setPledgeCall(address, 10_000));
      expect(own().bps).toBe(10_000);
    });

    it("only whoever controls a pledge can change it", async () => {
      const supporter = demoReads.pledges().pledges.find((p) => !p.byOwner)!;
      await expect(write(setPledgeCall(supporter.address, 1))).rejects.toThrow(/Only the account that controls this pledge/);
      await expect(write(lockPledgeCall(supporter.address, demoNow() + DAY))).rejects.toThrow(/Only the account that controls this pledge/);
      await expect(write(createPledgeCall(d, DEMO_COLLECTION, 0, 0))).rejects.toThrow(/between 0\.01% and 100%/);
    });
  });

  describe("with sales on other marketplaces", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      resetDemo();
    });

    it("every sale elsewhere pays its royalty into the pledge, and the keeper splits it once a day", async () => {
      const start = own();
      const waiting = (p: typeof start) => p.waiting.toFloor + p.waiting.toProject;
      const arrived = (p: typeof start) => waiting(p) + p.totalToFloor + p.totalToProject;
      const budget = demoReads.floorBid().budget;
      await sim(DAY + 60); // twelve sales, and one evening round of the keeper
      const sales = demoOutsideSales();
      expect(sales).toHaveLength(12);
      for (const sale of sales) {
        expect(sale.royalty).toBe((sale.price * 500n) / 10_000n);
        expect(sale.price).toBeGreaterThan(parseEther("0.96"));
        expect(sale.price).toBeLessThan(parseEther("1.17"));
      }
      const after = own();
      expect(arrived(after) - arrived(start)).toBe(sales.reduce((sum, sale) => sum + sale.royalty, 0n));
      expect(after.totalToFloor).toBeGreaterThan(start.totalToFloor);
      // half of it, and all of that half, is in the budget
      expect(demoReads.floorBid().budget - budget).toBe(after.totalToFloor - start.totalToFloor);
      expect(after.totalToFloor - start.totalToFloor).toBe(after.totalToProject - start.totalToProject);
    });

    it("a new pledge becomes the payout address", async () => {
      await write(createPledgeCall(d, DEMO_COLLECTION, 10_000, 0));
      const created = own();
      expect(created).toMatchObject({ bps: 10_000, byOwner: true, totalToFloor: 0n });
      expect(demoReads.pledges().count).toBe(3);
      await sim(4 * 3_600);
      expect(own().waiting.toFloor).toBeGreaterThan(0n);
      expect(own().waiting.toProject).toBe(0n);
    });
  });
});
