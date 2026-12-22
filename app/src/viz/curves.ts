// Pure maths behind the visualisations: the climbing bid, the vault's two locks, the falling auction
// price and the split of a sale. Integer functions mirror the contracts exactly (src/demo/sim.ts uses
// them too); the series builders turn them into points to draw. No React, no DOM: test/viz.test.ts
// covers it.

export const DAY = 86_400;
const BPS = 10_000n;

/** Wei as a floating-point ETH amount. For drawing only, never for money. */
export const toEth = (wei: bigint): number => Number(wei) / 1e18;

// ---------------------------------------------------------------- the rising bid

export type BidConfig = {
  /** Up to here the bid doubles every six hours; from here it climbs slowly. */
  basePrice: bigint;
  maxPrice: bigint;
  /** What the bid paid when this climb began; never above the base. */
  fromPrice: bigint;
  lastReset: number;
  /** The slow climb, as a share of the base a day. */
  growthBpsPerDay: number;
  stepDownBps: number;
  /** A paused bid does not climb. Left out: running. */
  active?: boolean;
};

/** The constants of `BuybackEngine`. */
export const ENGINE = {
  DOUBLING_TIME: 6 * 3_600,
  /** 0.0001 ETH: the lowest price paid, the lowest base, and where a new bid starts. */
  MIN_PRICE: 10n ** 14n,
  MAX_GROWTH_BPS_PER_DAY: 5_000,
  MAX_STEP_DOWN_BPS: 5_000,
  /** A cheap sale takes the base down by three steps, never by more than half before the step itself. */
  MAX_BASE_DROP_BPS: 5_000,
} as const;
const atLeastMin = (price: bigint): bigint => (price < ENGINE.MIN_PRICE ? ENGINE.MIN_PRICE : price);

/** How long a climb from `from` takes to reach `base`: the price doubles every six hours, in a straight line per doubling. */
export function secondsToBase(from: bigint, base: bigint): number {
  if (from <= 0n || from >= base) return 0;
  let last = from;
  let doublings = 0;
  while (last * 2n <= base) {
    last *= 2n;
    doublings++;
  }
  const doubling = BigInt(ENGINE.DOUBLING_TIME);
  return doublings * ENGINE.DOUBLING_TIME + Number(((base - last) * doubling + last - 1n) / last);
}

/** When the fast climb meets the base (its own start, if it began there). */
export const bidReachesBaseAt = (c: BidConfig): number => c.lastReset + secondsToBase(c.fromPrice, c.basePrice);

/** `BuybackEngine.curvePrice`: where the climb stands, whatever the budget can pay. */
export function bidAt(c: BidConfig, now: number): bigint {
  if (c.active === false) return c.fromPrice;
  let elapsed = Math.max(0, Math.floor(now - c.lastReset));
  const untilBase = secondsToBase(c.fromPrice, c.basePrice);
  if (elapsed < untilBase) {
    const price = c.fromPrice << BigInt(Math.floor(elapsed / ENGINE.DOUBLING_TIME));
    return price + (price * BigInt(elapsed % ENGINE.DOUBLING_TIME)) / BigInt(ENGINE.DOUBLING_TIME);
  }
  elapsed -= untilBase;
  const price = c.basePrice + (c.basePrice * BigInt(c.growthBpsPerDay) * BigInt(elapsed)) / (BPS * BigInt(DAY));
  return price > c.maxPrice ? c.maxPrice : price;
}

/**
 * Seconds until a bid that has just bought is back at the price it paid. It says how many tokens the terms
 * can buy at one price, however much money there is. Undefined: never, every sale lowers it for good.
 */
export function secondsToRecover(growthBpsPerDay: number, stepDownBps: number): number | undefined {
  if (stepDownBps === 0) return 0;
  if (growthBpsPerDay === 0) return undefined;
  return Math.ceil((stepDownBps * 10_000 * DAY) / ((10_000 - stepDownBps) * growthBpsPerDay));
}

/** `BuybackEngine.currentBid`: the climb, limited by what the collection's budget can pay. */
export function payableBid(curve: bigint, budget: bigint): bigint {
  return curve < budget ? curve : budget;
}

/**
 * Where the next climb starts and its base after a sale at `price` (`BuybackEngine._sell`). The climb
 * goes on one step below the sale. The base becomes one step below the higher of the sale and the old
 * base less three steps (half of it at most), so a sale limited by a thin budget cannot collapse it.
 */
export function afterSale(price: bigint, previousBase: bigint, stepDownBps: number): { basePrice: bigint; fromPrice: bigint } {
  const step = BPS - BigInt(stepDownBps);
  const drop = BigInt(Math.min(3 * stepDownBps, ENGINE.MAX_BASE_DROP_BPS));
  let anchor = (previousBase * (BPS - drop)) / BPS;
  if (price > anchor) anchor = price;
  return { basePrice: atLeastMin((anchor * step) / BPS), fromPrice: atLeastMin((price * step) / BPS) };
}

/** After money reached a budget that could not cover the climb: it goes on from what the budget held (`onBudgetIncrease`). */
export const afterLateMoney = (budgetBefore: bigint, base: bigint): { basePrice: bigint; fromPrice: bigint } => ({
  basePrice: budgetBefore > base ? budgetBefore : base,
  fromPrice: atLeastMin(budgetBefore),
});

/**
 * Where the climb goes on after new terms (`configureBid`, `_restart`): from the standing bid. It starts from
 * the bottom again if the new base is below that, or if the bid would drop less after a sale than before.
 */
export function afterNewTerms(standing: bigint, base: bigint, dropsLess = false): bigint {
  const from = atLeastMin(standing);
  return dropsLess || from > base ? ENGINE.MIN_PRICE : from;
}

/** When the climb reaches its cap, or undefined if it never does. */
export function bidReachesCapAt(c: BidConfig): number | undefined {
  const baseAt = bidReachesBaseAt(c);
  if (c.basePrice >= c.maxPrice) return baseAt;
  if (c.growthBpsPerDay <= 0 || c.basePrice <= 0n) return undefined;
  const gap = c.maxPrice - c.basePrice;
  const perDay = c.basePrice * BigInt(c.growthBpsPerDay);
  // seconds = gap * BPS * DAY / (base * growth), rounded up
  return baseAt + Number((gap * BPS * BigInt(DAY) + perDay - 1n) / perDay);
}

export type Point = { t: number; p: number };
/** What ended a climb: a sale into the bid, money that arrived when the budget could not cover it, or new terms. */
export type ClimbEnd = { time: number; kind: "fill"; price: bigint } | { time: number; kind: "money" | "terms" };
/** A climb that is over: the terms it ran under, and what ended it. */
export type Climb = { terms: BidConfig; end: ClimbEnd };

/** One climb as it is drawn, from its start to where it ended or is now. */
export type BidSegment = {
  from: number;
  to: number;
  /** Every corner of the climb: its start, each doubling, the base, the cap, its end. */
  points: Point[];
  /** Set for climbs that are over. */
  ended?: ClimbEnd;
};

function climb(c: BidConfig, to: number, ended?: ClimbEnd): BidSegment {
  const baseAt = bidReachesBaseAt(c);
  const corners = [c.lastReset];
  for (let t = c.lastReset + ENGINE.DOUBLING_TIME; t < baseAt; t += ENGINE.DOUBLING_TIME) corners.push(t);
  corners.push(baseAt);
  const capAt = bidReachesCapAt(c);
  if (capAt !== undefined) corners.push(capAt);
  const times = [...new Set(corners.filter((t) => t < to)), to];
  return { from: c.lastReset, to, points: times.map((t) => ({ t, p: toEth(bidAt(c, t)) })), ended };
}

/**
 * The bid's climbs so far. `past` is what the demo keeps; on a live chain the app reads no history, so
 * only the climb that is running now is drawn.
 */
export function bidSegments(current: BidConfig, past: readonly Climb[], now: number): BidSegment[] {
  return [...past.map((c) => climb(c.terms, c.end.time, c.end)), climb(current, Math.max(now, current.lastReset))];
}

/** The climbs as one line: each one's corners, and the vertical step to the next. */
export const bidPolyline = (segments: readonly BidSegment[]): Point[] => segments.flatMap((s) => s.points);

/** Where the climb goes from `now` until `to` if nobody sells into it: its corners, for the dashed line. */
export function bidAhead(c: BidConfig, now: number, to: number): Point[] {
  return climb(c, to).points.filter((pt) => pt.t > now).reduce<Point[]>((line, pt) => [...line, pt], [{ t: now, p: toEth(bidAt(c, now)) }]);
}

/** How many fills at the current bid the budget covers. */
export function fillsCovered(budget: bigint, bid: bigint): number {
  return bid === 0n ? 0 : Number((budget * 100n) / bid) / 100;
}

// ---------------------------------------------------------------- the vault's locks

/**
 * The Vault's moving lock (`Vault.sol`). From `MIN_LOCK` a holding takes part in a daily random draw,
 * with a chance that rises with its age; a picked holding unlocks only if the collection's 30-day
 * median floor reaches a multiple of its purchase price that falls with age, and only while the
 * collection's weekly release cap has room.
 */
export const VAULT = {
  MIN_LOCK: 90 * DAY,
  FULL_AGE: 365 * DAY,
  UNLOCK_START_BPS: 13_000,
  UNLOCK_END_BPS: 10_000,
  DRAW_START_BPS: 50,
  DRAW_END_BPS: 500,
  ROUND_INTERVAL: DAY,
  ROUND_TIMEOUT: DAY,
  SEED_LIFETIME: DAY,
  SAMPLE_INTERVAL: DAY,
  FLOOR_SAMPLES: 30,
  MIN_FLOOR_SAMPLES: 15,
  RELEASE_PERIOD: 7 * DAY,
  RELEASE_CAP_BPS: 500,
  PLAYERS_LOCK: 30 * DAY,
  AUCTION_NOTICE: DAY,
} as const;

/** `Vault._ramp`: linear from `atStart` at `MIN_LOCK` to `atEnd` at `FULL_AGE`, flat outside. */
function ramp(age: number, atStart: number, atEnd: number): number {
  if (age <= VAULT.MIN_LOCK) return atStart;
  if (age >= VAULT.FULL_AGE) return atEnd;
  const progress = BigInt(Math.floor(age - VAULT.MIN_LOCK));
  const span = BigInt(VAULT.FULL_AGE - VAULT.MIN_LOCK);
  return atStart > atEnd
    ? atStart - Number((BigInt(atStart - atEnd) * progress) / span)
    : atStart + Number((BigInt(atEnd - atStart) * progress) / span);
}
/** `Vault.requiredFloorBps`: the 30-day median floor a holding of this age needs, in basis points of its price. */
export const requiredFloorBps = (age: number): number => ramp(age, VAULT.UNLOCK_START_BPS, VAULT.UNLOCK_END_BPS);
/** `Vault.drawChanceBps`: the chance, in basis points, that one daily draw picks a holding of this age. */
export const drawChanceBps = (age: number): number => ramp(age, VAULT.DRAW_START_BPS, VAULT.DRAW_END_BPS);
/** The floor a holding needs at this age (`Vault._required`). */
export const requiredFloor = (purchasePrice: bigint, age: number): bigint => (purchasePrice * BigInt(requiredFloorBps(age))) / BPS;
/** The unlock price at the start of the ramp, 130% of the purchase price: the reserve after a governance unlock. */
export const UNLOCK_BPS = BigInt(VAULT.UNLOCK_START_BPS);
export const unlockPrice = (purchasePrice: bigint): bigint => (purchasePrice * UNLOCK_BPS) / BPS;
/** `Vault._newCap`: a new weekly window lets 5% of the collection's held holdings unlock, and at least one. */
export const releaseCap = (held: number): number => Math.max(1, Math.floor((held * VAULT.RELEASE_CAP_BPS) / 10_000));
/** A basis-points multiple as a percentage, without trailing zeros ("117.5%"). */
export const bpsPercent = (bps: number): string => `${Number((bps / 100).toFixed(2))}%`;

/** The time lock: how far through it the holding is, and what is left. */
export function timeLock(acquiredAt: number, lockedUntil: number, now: number): { progress: number; remaining: number; open: boolean } {
  const total = Math.max(1, lockedUntil - acquiredAt);
  const progress = Math.min(1, Math.max(0, (now - acquiredAt) / total));
  return { progress, remaining: Math.max(0, lockedUntil - now), open: now >= lockedUntil };
}

/**
 * The price condition: a floor against the required multiple of the purchase price (130% unless
 * given). `ratio` is floor / purchase price; `progress` is how far the floor has come from the
 * purchase price to the trigger, 0..1.
 */
export function priceLock(purchasePrice: bigint, floor: bigint | undefined, requiredBps: number = VAULT.UNLOCK_START_BPS): { trigger: bigint; ratio: number; progress: number; open: boolean } {
  const trigger = (purchasePrice * BigInt(requiredBps)) / BPS;
  if (floor === undefined || purchasePrice === 0n) return { trigger, ratio: 0, progress: 0, open: false };
  const ratio = Number((floor * 10_000n) / purchasePrice) / 10_000;
  const span = requiredBps / 10_000 - 1;
  return { trigger, ratio, progress: span <= 0 ? (floor >= trigger ? 1 : 0) : Math.min(1, Math.max(0, (ratio - 1) / span)), open: floor >= trigger };
}

// ---------------------------------------------------------------- the falling auction

export type AuctionShape = { startPrice: bigint; endPrice: bigint; startTime: number };

/**
 * `Vault.auctionPrice`: from `startTime`, a day after the auction was started, the price halves every
 * `halfLife`, falls linearly within each period and holds at the reserve. Before that it stands at the
 * opening price and nobody can buy.
 */
export function auctionPriceAt(a: AuctionShape, now: number, halfLife = DAY): bigint {
  const elapsed = Math.max(0, Math.floor(now - a.startTime));
  let price = a.startPrice >> BigInt(Math.min(127, Math.floor(elapsed / halfLife)));
  price -= ((price / 2n) * BigInt(elapsed % halfLife)) / BigInt(halfLife);
  return price > a.endPrice ? price : a.endPrice;
}

/** When the price reaches the reserve (same result as lib/reads.ts auctionReachesReserveAt). */
export function auctionEndsAt(a: AuctionShape, halfLife = DAY): number {
  let price = a.startPrice;
  let periods = 0;
  while (periods < 128 && price / 2n > a.endPrice) {
    price /= 2n;
    periods++;
  }
  if (price <= a.endPrice) return a.startTime + periods * halfLife;
  const half = price / 2n;
  const seconds = half === 0n ? 0n : ((price - a.endPrice) * BigInt(halfLife) + half - 1n) / half;
  return a.startTime + periods * halfLife + Number(seconds);
}

/** The whole fall as points, `perPeriod` samples to each halving, ending exactly at the reserve. */
export function auctionSeries(a: AuctionShape, halfLife = DAY, perPeriod = 8): Point[] {
  const end = auctionEndsAt(a, halfLife);
  const points: Point[] = [];
  const step = halfLife / perPeriod;
  for (let t = a.startTime; t < end; t += step) points.push({ t, p: toEth(auctionPriceAt(a, t, halfLife)) });
  points.push({ t: end, p: toEth(a.endPrice) });
  return points;
}

// ---------------------------------------------------------------- who receives what

export type SaleSplit = { seller: bigint; royalty: bigint; fee: bigint; toProject: bigint; toBudget: bigint };

/**
 * A marketplace sale: the fee and the (already capped) royalty come off the price and the seller
 * keeps the rest; the project's share is taken from the fee and the remainder is buyback budget.
 */
export function saleSplit(price: bigint, feeBps: bigint, royalty: bigint, projectShareBps: bigint | number): SaleSplit {
  const fee = (price * feeBps) / BPS;
  const toProject = (fee * BigInt(projectShareBps)) / BPS;
  return { seller: price - fee - royalty, royalty, fee, toProject, toBudget: fee - toProject };
}

// ---------------------------------------------------------------- drawing helpers

/** A linear scale from a domain to a range; `clamp` keeps the result inside the range. */
export function scale(d0: number, d1: number, r0: number, r1: number, clamp = false): (v: number) => number {
  const span = d1 - d0 || 1;
  return (v) => {
    let k = (v - d0) / span;
    if (clamp) k = Math.min(1, Math.max(0, k));
    return r0 + k * (r1 - r0);
  };
}

/** Points as an SVG path through the two scales. */
export function pathOf(points: readonly Point[], x: (t: number) => number, y: (p: number) => number): string {
  return points.map((pt, i) => `${i === 0 ? "M" : "L"}${x(pt.t).toFixed(1)},${y(pt.p).toFixed(1)}`).join("");
}

/** Round axis ticks: about `count` of them between lo and hi. */
export function ticks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** A small deterministic hash, for procedural token tiles. */
export function hash32(n: bigint | number): number {
  let h = Number(BigInt(n) % 4294967291n) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A 5×5 left-right symmetric pattern and a hue for a token id: a stand-in face, not its artwork. */
export function tokenPattern(tokenId: bigint | number): { hue: number; cells: boolean[] } {
  const h = hash32(tokenId);
  const cells: boolean[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const mirrored = col < 3 ? col : 4 - col;
      cells.push(((h >>> (row * 3 + mirrored)) & 1) === 1);
    }
  }
  return { hue: h % 360, cells };
}
