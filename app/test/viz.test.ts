// The pure maths behind the charts and the landing page's explainer model.
import { describe, expect, it } from "vitest";
import { parseEther } from "viem";
import { auctionReachesReserveAt } from "../src/lib/reads";
import { bidState } from "../src/viz/charts";
import {
  afterLateMoney,
  afterNewTerms,
  afterSale,
  auctionEndsAt,
  auctionPriceAt,
  auctionSeries,
  bidAhead,
  bidAt,
  bidPolyline,
  bidReachesBaseAt,
  bidReachesCapAt,
  bidSegments,
  bpsPercent,
  DAY,
  drawChanceBps,
  ENGINE,
  fillsCovered,
  payableBid,
  priceLock,
  releaseCap,
  requiredFloor,
  requiredFloorBps,
  saleSplit,
  scale,
  secondsToBase,
  secondsToRecover,
  ticks,
  timeLock,
  toEth,
  tokenPattern,
  unlockPrice,
  type BidConfig,
  type Climb,
} from "../src/viz/curves";
import { ALL_SOURCES, flowPath, layoutFor, type FlyLayout, type FlyNode, type FlySource } from "../src/viz/Flywheel";
import {
  advance,
  catchAuction,
  drawHolding,
  initialModel,
  modelAuctionPrice,
  modelBid,
  modelCurve,
  modelDaysToBase,
  modelDrawChance,
  modelLock,
  modelRequiredMultiple,
  raffle,
  royaltySale,
  RULES,
  sellIntoBid,
  setDay,
  setFloor,
  skipToUnlock,
  startAuction,
  trade,
  unlock,
  wager,
} from "../src/viz/flywheelModel";

const ETH = parseEther("1");
const HOUR = 3_600;
/** Up from 0.1 to a base of 0.9: three doublings (18 h) and an eighth of the fourth (45 min). */
const TO_BASE = 18 * HOUR + 45 * 60;
const config: BidConfig = { basePrice: parseEther("0.9"), maxPrice: parseEther("1.5"), fromPrice: parseEther("0.1"), lastReset: 1_000, growthBpsPerDay: 1_000, stepDownBps: 1_500 };

describe("the bid curve", () => {
  it("doubles every six hours up to the base, in a straight line per doubling (BuybackEngine.curvePrice)", () => {
    expect(secondsToBase(config.fromPrice, config.basePrice)).toBe(TO_BASE);
    expect(bidAt(config, 0)).toBe(parseEther("0.1")); // never before its start
    expect(bidAt(config, 1_000)).toBe(parseEther("0.1"));
    expect(bidAt(config, 1_000 + 3 * HOUR)).toBe(parseEther("0.15"));
    expect(bidAt(config, 1_000 + 6 * HOUR)).toBe(parseEther("0.2"));
    expect(bidAt(config, 1_000 + 12 * HOUR)).toBe(parseEther("0.4"));
    expect(bidAt(config, 1_000 + 18 * HOUR)).toBe(parseEther("0.8"));
    expect(bidReachesBaseAt(config)).toBe(1_000 + TO_BASE);
    expect(bidAt(config, 1_000 + TO_BASE)).toBe(parseEther("0.9"));
    // a new bid starts at 0.0001 ETH: thirteen doublings and a bit to 1 ETH, a little over three days
    expect(secondsToBase(ENGINE.MIN_PRICE, ETH)).toBe(13 * 6 * HOUR + 4_768);
    // a climb that begins at its base has no fast part
    expect(secondsToBase(ETH, ETH)).toBe(0);
  });

  it("says how long it takes to get back to the price of the last sale", () => {
    // the usual terms: a drop of 15% and a climb of 10% of the new base a day, a little over one and three quarter days
    const back = secondsToRecover(1_000, 1_500)!;
    expect(back).toBe(Math.ceil((DAY * 30) / 17));
    const afterSale: BidConfig = { ...config, maxPrice: 2n * ETH, basePrice: parseEther("0.85"), fromPrice: parseEther("0.85"), lastReset: 0 };
    expect(bidAt(afterSale, back)).toBeGreaterThanOrEqual(ETH);
    expect(bidAt(afterSale, back - 60)).toBeLessThan(ETH);
    expect(secondsToRecover(5_000, 500)).toBe(9_095); // steep and shallow: two and a half hours
    expect(secondsToRecover(1_000, 0)).toBe(0); // no drop: at the same price at once
    expect(secondsToRecover(0, 1_500)).toBeUndefined(); // no climb: never
  });

  it("climbs slowly from the base and stops at the cap", () => {
    const atBase = 1_000 + TO_BASE;
    expect(bidAt(config, atBase + DAY)).toBe(parseEther("0.99"));
    expect(bidAt(config, atBase + DAY / 2)).toBe(parseEther("0.945"));
    expect(bidAt(config, atBase + 30 * DAY)).toBe(parseEther("1.5"));
    // 0.6 above a 0.9 base at 0.09 a day: six and two thirds days
    expect(bidReachesCapAt(config)).toBe(atBase + Math.ceil((DAY * 20) / 3));
    expect(bidAt(config, bidReachesCapAt(config)!)).toBe(parseEther("1.5"));
    expect(bidReachesCapAt({ ...config, growthBpsPerDay: 0 })).toBeUndefined();
    expect(bidReachesCapAt({ ...config, maxPrice: config.basePrice })).toBe(atBase);
    // a paused bid stands still
    expect(bidAt({ ...config, active: false }, atBase + DAY)).toBe(config.fromPrice);
  });

  it("the bid is the climb limited by the budget, and has a state for each case", () => {
    expect(payableBid(parseEther("0.95"), 5n * ETH)).toBe(parseEther("0.95"));
    expect(payableBid(parseEther("0.95"), parseEther("0.4"))).toBe(parseEther("0.4"));
    const bid = { ...config, active: true };
    const atBase = 1_000 + TO_BASE;
    expect(bidState({ ...bid, budget: 5n * ETH }, 1_000 + HOUR)).toBe("climbing");
    expect(bidState({ ...bid, budget: 5n * ETH }, atBase)).toBe("rising");
    expect(bidState({ ...bid, budget: 5n * ETH }, atBase + 30 * DAY)).toBe("capped");
    expect(bidState({ ...bid, budget: parseEther("0.4") }, atBase)).toBe("budget");
    // less than the lowest price the engine pays is nothing to sell into
    expect(bidState({ ...bid, budget: ENGINE.MIN_PRICE - 1n }, 1_000)).toBe("empty");
    expect(bidState({ ...bid, budget: 0n }, atBase)).toBe("empty");
    expect(bidState({ ...bid, budget: 5n * ETH, active: false }, atBase)).toBe("inactive");
    expect(bidState({ ...bid, budget: 5n * ETH, active: false, onHold: true }, atBase)).toBe("hold");
    expect(fillsCovered(5n * ETH, parseEther("1.25"))).toBe(4);
    expect(fillsCovered(ETH, 0n)).toBe(0);
  });

  it("after a sale the climb goes on one step below it, and the base falls by three steps and one at most", () => {
    expect(afterSale(ETH, parseEther("0.9"), 1_500)).toEqual({ basePrice: parseEther("0.85"), fromPrice: parseEther("0.85") });
    expect(afterSale(parseEther("0.6"), parseEther("0.9"), 1_500)).toEqual({ basePrice: parseEther("0.51"), fromPrice: parseEther("0.51") });
    // a sale far below the base, by a thin budget or early in the climb: only the start follows it all the way
    expect(afterSale(parseEther("0.01"), parseEther("0.9"), 1_500)).toEqual({ basePrice: parseEther("0.42075"), fromPrice: parseEther("0.0085") });
    // from a drop of a sixth on, three steps would be more than half the base: one sale takes no more than that
    expect(afterSale(parseEther("0.1"), ETH, 4_000)).toEqual({ basePrice: parseEther("0.3"), fromPrice: parseEther("0.06") });
    expect(afterSale(ENGINE.MIN_PRICE, ETH, 5_000)).toEqual({ basePrice: parseEther("0.25"), fromPrice: ENGINE.MIN_PRICE });
    // neither ever falls below the lowest price the engine pays
    expect(afterSale(ENGINE.MIN_PRICE, ENGINE.MIN_PRICE, 5_000)).toEqual({ basePrice: ENGINE.MIN_PRICE, fromPrice: ENGINE.MIN_PRICE });
  });

  it("neither late money nor new terms make it jump, and lowering it costs the whole climb", () => {
    expect(afterLateMoney(parseEther("0.3"), parseEther("0.9"))).toEqual({ basePrice: parseEther("0.9"), fromPrice: parseEther("0.3") });
    // a budget that held more than the base was the bid, and the base follows it
    expect(afterLateMoney(parseEther("1.2"), parseEther("0.9"))).toEqual({ basePrice: parseEther("1.2"), fromPrice: parseEther("1.2") });
    expect(afterLateMoney(0n, parseEther("0.9")).fromPrice).toBe(ENGINE.MIN_PRICE);
    expect(afterNewTerms(parseEther("0.5"), 5n * ETH)).toBe(parseEther("0.5"));
    expect(afterNewTerms(parseEther("0.5"), parseEther("0.5"))).toBe(parseEther("0.5"));
    expect(afterNewTerms(parseEther("0.5"), parseEther("0.5") - 1n)).toBe(ENGINE.MIN_PRICE);
    expect(afterNewTerms(parseEther("0.5"), 5n * ETH, true)).toBe(ENGINE.MIN_PRICE); // a smaller drop after a sale
    expect(afterNewTerms(0n, 5n * ETH)).toBe(ENGINE.MIN_PRICE); // a bid that was not open
  });

  it("draws each climb corner by corner, and what ended it", () => {
    const sold = 1_000 + TO_BASE + DAY; // at 0.99
    const next = afterSale(parseEther("0.99"), config.basePrice, 1_500);
    const past: Climb[] = [{ terms: config, end: { time: sold, kind: "fill", price: parseEther("0.99") } }];
    const running: BidConfig = { ...config, ...next, lastReset: sold };
    const segments = bidSegments(running, past, sold + DAY);
    expect(segments).toHaveLength(2);
    expect(segments[0].points.map((pt) => pt.p)).toEqual([0.1, 0.2, 0.4, 0.8, 0.9, 0.99]);
    expect(segments[0].points.map((pt) => pt.t - 1_000)).toEqual([0, 6 * HOUR, 12 * HOUR, 18 * HOUR, TO_BASE, TO_BASE + DAY]);
    expect(segments[0].ended).toMatchObject({ kind: "fill", price: parseEther("0.99") });
    // the next one goes on one step below the sale, which is its base
    expect(segments[1].ended).toBeUndefined();
    expect(segments[1].points[0]).toEqual({ t: sold, p: toEth(next.fromPrice) });
    expect(segments[1].points.at(-1)!.p).toBeCloseTo(0.99 * 0.85 * 1.1, 9);
    expect(bidPolyline(segments)).toHaveLength(segments[0].points.length + segments[1].points.length);
    // a climb that hit its cap has a corner there
    const [capped] = bidSegments(config, [], 1_000 + 30 * DAY);
    expect(capped.points.at(-2)).toEqual({ t: bidReachesCapAt(config), p: 1.5 });
    // and the dashed line ahead starts at the bid as it is now and turns at the corners still to come
    const ahead = bidAhead(config, 1_000 + 13 * HOUR, 1_000 + TO_BASE + DAY);
    expect(ahead[0]).toEqual({ t: 1_000 + 13 * HOUR, p: toEth(bidAt(config, 1_000 + 13 * HOUR)) });
    expect(ahead.slice(1).map((pt) => pt.p)).toEqual([0.8, 0.9, 0.99]);
  });
});

describe("the vault's locks", () => {
  it("the moving lock's ramps, as Vault.sol computes them", () => {
    // 130% at 90 days falling to 100% at a year; 0.5% a draw rising to 5%; integer basis points
    expect([0, 90, 91, 227.5, 364, 365, 900].map((d) => requiredFloorBps(d * DAY))).toEqual([13_000, 13_000, 12_990, 11_500, 10_011, 10_000, 10_000]);
    expect([0, 90, 91, 227.5, 364, 365, 900].map((d) => drawChanceBps(d * DAY))).toEqual([50, 50, 51, 275, 498, 500, 500]);
    expect(requiredFloor(parseEther("0.8"), 365 * DAY)).toBe(parseEther("0.8"));
    // 5% of the held holdings may unlock in a week, and at least one
    expect([0, 1, 19, 20, 39, 40, 100].map(releaseCap)).toEqual([1, 1, 1, 1, 1, 2, 5]);
    expect(bpsPercent(11_500)).toBe("115%");
    expect(bpsPercent(12_990)).toBe("129.9%");
    expect(bpsPercent(50)).toBe("0.5%");
    expect(priceLock(parseEther("0.8"), parseEther("0.8"), 10_000)).toMatchObject({ trigger: parseEther("0.8"), open: true, progress: 1 });
  });

  it("time lock and price lock", () => {
    expect(timeLock(0, 180 * DAY, 45 * DAY)).toEqual({ progress: 0.25, remaining: 135 * DAY, open: false });
    expect(timeLock(0, 180 * DAY, 200 * DAY)).toEqual({ progress: 1, remaining: 0, open: true });
    expect(unlockPrice(parseEther("0.8"))).toBe(parseEther("1.04"));
    expect(priceLock(parseEther("0.8"), ETH)).toMatchObject({ trigger: parseEther("1.04"), ratio: 1.25, open: false });
    expect(priceLock(parseEther("0.8"), ETH).progress).toBeCloseTo(0.8333, 3);
    expect(priceLock(parseEther("0.8"), parseEther("1.04")).open).toBe(true);
    expect(priceLock(parseEther("0.8"), undefined)).toMatchObject({ open: false, progress: 0 });
    expect(priceLock(ETH, parseEther("0.5")).progress).toBe(0);
  });
});

describe("the falling auction", () => {
  const auction = { startPrice: parseEther("16.64"), endPrice: parseEther("1.04"), startTime: 5_000 };
  it("halves every period, falls linearly inside one and holds at the reserve (Vault.auctionPrice)", () => {
    expect(auctionPriceAt(auction, 5_000)).toBe(parseEther("16.64"));
    expect(auctionPriceAt(auction, 5_000 + DAY)).toBe(parseEther("8.32"));
    expect(auctionPriceAt(auction, 5_000 + DAY / 2)).toBe(parseEther("12.48"));
    expect(auctionPriceAt(auction, 5_000 + 3 * DAY)).toBe(parseEther("2.08"));
    expect(auctionPriceAt(auction, 5_000 + 4 * DAY)).toBe(parseEther("1.04"));
    expect(auctionPriceAt(auction, 5_000 + 40 * DAY)).toBe(parseEther("1.04"));
    expect(auctionEndsAt(auction)).toBe(5_000 + 4 * DAY);
  });
  it("agrees with the app's own reserve-time function, also for a reserve inside a period", () => {
    for (const end of ["1.04", "1.5", "3", "16.64", "0.001"]) {
      const a = { ...auction, endPrice: parseEther(end) };
      expect(auctionEndsAt(a, DAY)).toBe(auctionReachesReserveAt(a, DAY));
      expect(auctionPriceAt(a, auctionEndsAt(a))).toBe(a.endPrice);
    }
  });
  it("samples the fall for drawing, monotonically, ending on the reserve", () => {
    const series = auctionSeries(auction, DAY, 8);
    expect(series[0]).toEqual({ t: 5_000, p: 16.64 });
    expect(series.at(-1)).toEqual({ t: 5_000 + 4 * DAY, p: 1.04 });
    for (let i = 1; i < series.length; i++) expect(series[i].p).toBeLessThanOrEqual(series[i - 1].p);
  });
});

describe("who receives what", () => {
  it("splits a sale: fee, project share from the fee, royalty, the rest to the seller", () => {
    const split = saleSplit(ETH, 200n, parseEther("0.05"), 1_000);
    expect(split).toEqual({ seller: parseEther("0.93"), royalty: parseEther("0.05"), fee: parseEther("0.02"), toProject: parseEther("0.002"), toBudget: parseEther("0.018") });
    expect(split.seller + split.royalty + split.toProject + split.toBudget).toBe(ETH);
    expect(saleSplit(ETH, 200n, 0n, 0).toBudget).toBe(parseEther("0.02"));
  });
});

describe("drawing helpers", () => {
  it("scales, ticks and token patterns", () => {
    const s = scale(0, 10, 100, 200);
    expect(s(5)).toBe(150);
    expect(scale(0, 10, 0, 1, true)(25)).toBe(1);
    expect(ticks(0.9, 1.5, 4)).toEqual([1, 1.2, 1.4]);
    expect(ticks(1, 1)).toEqual([1]);
    const a = tokenPattern(7n);
    expect(a).toEqual(tokenPattern(7));
    expect(a.cells).toHaveLength(25);
    // mirrored left to right
    for (let row = 0; row < 5; row++) expect(a.cells[row * 5]).toBe(a.cells[row * 5 + 4]);
    expect(tokenPattern(8n).cells.join()).not.toBe(a.cells.join());
  });
});

describe("the explainer model follows the contracts' rules", () => {
  it("income reaches the budget: the pledged part of a royalty, 2% of a sale here, half of the 2% edge of a wager", () => {
    const start = { ...initialModel(), budget: 5 };
    expect(royaltySale(start, 1).model.budget).toBeCloseTo(5 + RULES.royalty * RULES.pledged, 12);
    expect(royaltySale(start, 1).events).toEqual([{ flow: "royalty", amount: 0.025 }]);
    expect(trade(start, 1).model.budget).toBeCloseTo(5.02, 12);
    expect(trade(start, 1).events).toEqual([{ flow: "trade", amount: 0.02 }]);
    expect(wager(start, 1).model.budget).toBeCloseTo(5.01, 12);
    expect(wager(trade(royaltySale(start, 1).model, 1).model, 1).model.income).toEqual({ royalties: 0.025, trading: 0.02, games: 0.01 });
  });

  it("climbs like the engine: the same prices as the integer maths, all the way to the cap", () => {
    const m = initialModel();
    const engine: BidConfig = { ...config, lastReset: 0 };
    expect(modelDaysToBase(m.bidFrom, m.bidBase) * DAY).toBeCloseTo(TO_BASE, 6);
    for (const days of [0, 0.1, 0.25, 0.6, 0.75, 0.78, 1, 3, 9]) expect(modelCurve(advance(m, days))).toBeCloseTo(toEth(bidAt(engine, days * DAY)), 9);
  });

  it("the bid is limited by the budget, and money that arrives then never makes it jump", () => {
    const m = advance(initialModel(), 2); // budget 0.6, and the climb has passed its base
    expect(modelCurve(m)).toBeGreaterThan(0.9);
    expect(modelBid(m)).toBe(0.6);
    const fed = trade(m, 25); // +0.5
    expect(fed.events.at(-1)).toEqual({ flow: "restart" });
    expect(modelBid(fed.model)).toBeCloseTo(0.6, 12); // what it was, though the budget now holds 1.1
    expect(modelBid(advance(fed.model, 0.125))).toBeCloseTo(0.9, 12); // and up again at the usual pace
    // a budget that already covers the climb grows without touching it
    expect(trade(fed.model, 1).events).toHaveLength(1);

    // a sale by a thin budget: the climb goes on one step below it, and so does the base
    const thin = sellIntoBid(m);
    expect(thin.events).toEqual([{ flow: "pay", amount: 0.6 }, { flow: "deposit", id: 1 }]);
    expect(thin.model.budget).toBe(0);
    expect(thin.model.bidBase).toBeCloseTo(0.6 * (1 - RULES.stepDown), 12);
    expect(thin.model.bidFrom).toBeCloseTo(0.6 * (1 - RULES.stepDown), 12);
    expect(sellIntoBid(thin.model).refused).toMatch(/budget is empty/);
    // with much less in the budget the base stops at three steps and one down; the start does not
    const thinner = sellIntoBid({ ...m, budget: 0.1 }).model;
    expect(thinner.bidBase).toBeCloseTo(0.9 * (1 - 3 * RULES.stepDown) * (1 - RULES.stepDown), 12);
    expect(thinner.bidFrom).toBeCloseTo(0.085, 12);
    // a budget that held more than the base was the bid, and the base follows it
    const rich = trade({ ...advance(initialModel(), 6), budget: 1.2 }, 5);
    expect(rich.events.at(-1)).toEqual({ flow: "restart" });
    expect(rich.model.bidBase).toBeCloseTo(1.2, 12);
    expect(modelBid(rich.model)).toBeCloseTo(1.2, 12);
  });

  it("the moving lock: a daily draw from 90 days, a falling floor multiple, then auctions from 16 times the reserve", () => {
    // a holding bought at 0.9
    const bought = () => sellIntoBid({ ...initialModel(), budget: 5, bidFrom: 0.9 }).model;
    let m = bought();
    const h = m.holdings[0];
    expect(h).toMatchObject({ price: 0.9, status: "locked" });
    expect(unlock(m, 1).refused).toMatch(/joins the daily draw in 90 days/);
    expect(drawHolding(m, 1, 0).refused).toMatch(/joins the daily draw in 90 days/);
    // the chance rises and the required multiple falls between 90 days and a year, flat outside
    expect([modelDrawChance(0), modelDrawChance(90), modelDrawChance(365), modelDrawChance(500)]).toEqual([0.005, 0.005, 0.05, 0.05]);
    expect(modelDrawChance(227.5)).toBeCloseTo(0.0275, 12);
    expect(modelRequiredMultiple(90)).toBe(1.3);
    expect(modelRequiredMultiple(227.5)).toBeCloseTo(1.15, 12);
    expect(modelRequiredMultiple(400)).toBe(1);
    m = setDay(m, 90);
    expect(modelLock(m, m.holdings[0])).toMatchObject({ eligible: true, price: false, picked: false, drawnToday: false });
    expect(unlock(m, 1).refused).toMatch(/not picked/);
    // one draw a day; a roll above the chance does not pick it
    const missed = drawHolding(m, 1, 0.5).model;
    expect(modelLock(missed, missed.holdings[0])).toMatchObject({ drawnToday: true, picked: false });
    expect(drawHolding(missed, 1, 0).refused).toMatch(/Wait a day/);
    m = drawHolding(advance(missed, 1), 1, 0.004).model;
    expect(modelLock(m, m.holdings[0]).picked).toBe(true);
    expect(unlock(m, 1).refused).toMatch(/1\.1\d\d ETH \(129\.\d% of the purchase price\)/);
    // a picked holding is not picked tomorrow
    expect(modelLock(advance(m, 1), m.holdings[0]).picked).toBe(false);
    m = setFloor(m, 1.17);
    m = unlock(m, 1).model;
    expect(m.holdings[0]).toMatchObject({ status: "unlocked" });
    expect(m.holdings[0].unlockMultiple).toBeCloseTo(1.3 - (0.3 * 1) / 275, 12);
    expect(setDay(m, 3).day).toBe(91); // time does not run back past something that already happened
    // skipping ahead draws day by day until one picks it, with the floor kept at the multiple that day needs
    const rolls = [0.9, 0.9, 0.001];
    const skipped = skipToUnlock(bought(), 1, () => rolls.shift() ?? 0.9).model;
    expect(skipped.holdings[0]).toMatchObject({ status: "unlocked", unlockedDay: 92 });
    expect(skipped.floor).toBeGreaterThanOrEqual(0.9 * modelRequiredMultiple(92));
    m = { ...m, holdings: m.holdings.map((x) => ({ ...x, unlockMultiple: 1.3 })) };
    const started = startAuction(m, 1);
    const a = started.model.holdings[0].auction!;
    expect(a.reserve).toBeCloseTo(1.17, 12);
    expect(a.start).toBeCloseTo(18.72, 12);
    // announced on day 91, it opens on day 92: until then it stands at its opening price and nobody can buy
    expect(a.startDay).toBe(92);
    expect(modelAuctionPrice(a, 91.5)).toBeCloseTo(18.72, 12);
    expect(catchAuction(advance(started.model, 0.5), 1).refused).toMatch(/opens a day after it was announced/);
    expect(modelAuctionPrice(a, 93)).toBeCloseTo(9.36, 12);
    expect(modelAuctionPrice(a, 93.5)).toBeCloseTo(7.02, 12);
    expect(modelAuctionPrice(a, 300)).toBeCloseTo(1.17, 12);
    const caught = catchAuction(advance(started.model, 4), 1);
    expect(caught.events[0]).toMatchObject({ flow: "proceeds" });
    expect(caught.model.holdings[0]).toMatchObject({ status: "sold" });
    expect(caught.model.budget).toBeCloseTo(started.model.budget + 18.72 / 8, 9);
    // or the raffle: no ETH moves
    const raffled = raffle(m, 1);
    expect(raffled.events).toEqual([{ flow: "toRaffle", id: 1 }]);
    expect(raffled.model.budget).toBe(m.budget);
  });
});

describe("the flywheel drawing", () => {
  const SETS: readonly (readonly FlySource[])[] = [ALL_SOURCES, ["royalties"], ["royalties", "trading"], ["royalties", "trading", "games"]];
  const LAYOUTS: readonly FlyLayout[] = ["wide", "tall", "strip"];
  const cases = LAYOUTS.flatMap((layout) => SETS.map((sources) => [layout, sources] as const));

  it.each(cases)("%s with %j: nothing overlaps and nothing leaves the drawing", (layout, sources) => {
    const spec = layoutFor(layout, sources);
    const shown = (Object.keys(spec.nodes) as FlyNode[]).filter((node) => !ALL_SOURCES.includes(node as FlySource) || sources.includes(node as FlySource));
    for (const node of shown) {
      const r = spec.nodes[node];
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(spec.width);
      expect(r.y + r.h).toBeLessThanOrEqual(spec.height);
      for (const other of shown) {
        if (other === node) continue;
        const o = spec.nodes[other];
        const apart = r.x + r.w <= o.x || o.x + o.w <= r.x || r.y + r.h <= o.y || o.y + o.h <= r.y;
        expect(apart, `${node} and ${other}`).toBe(true);
      }
    }
  });

  it.each(cases)("%s with %j: the sources' lines meet the budget in the order of the boxes, so none cross", (layout, sources) => {
    const spec = layoutFor(layout, sources);
    const flows = { royalties: "royalty", trading: "trade", games: "games", more: "more" } as const;
    const entries = ALL_SOURCES.filter((source) => sources.includes(source)).map((source) => spec.flows[flows[source]][1][2]!);
    expect(entries).toEqual([...entries].sort((a, b) => a - b));
    expect(new Set(entries).size).toBe(entries.length);
    for (const source of sources) expect(flowPath(spec, flows[source])).toMatch(/^M[\d.-]+[ ,]/);
  });
});
