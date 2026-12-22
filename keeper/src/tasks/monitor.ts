// Monitoring. Sends nothing. Prints the figures docs/ECONOMICS-REVIEW.md (end of section 1.6) says a
// deployer must watch, plus the state of the games bankroll, randomness and ownership.
import { type Address, formatEther, getAddress, isAddressEqual, zeroAddress } from "viem";
import { type Ctx, type Head, readerAt } from "../context.ts";
import { duration, eth } from "../logger.ts";
import { eventsOf, getLogsChunked, scanFrom } from "../logs.ts";
import type { Finding, TaskReport } from "../types.ts";
import { fetchOpenBets } from "./games.ts";
import { LOT, fetchLotteryRounds } from "./lottery.ts";
import { TR, fetchTicketRaffles } from "./ticketRaffle.ts";
import { VR, fetchVaultRaffles } from "./vaultRaffle.ts";

const BPS = 10_000n;
const DAY = 86_400n;
const warn = (code: string, message: string, data?: Record<string, unknown>): Finding => ({ task: "monitor", level: "warn", code, message, data });
const error = (code: string, message: string, data?: Record<string, unknown>): Finding => ({ task: "monitor", level: "error", code, message, data });
const info = (code: string, message: string, data?: Record<string, unknown>): Finding => ({ task: "monitor", level: "info", code, message, data });

/** a / b as a number with four decimals; null when b is zero. */
export function ratio(a: bigint, b: bigint): number | null {
  if (b === 0n) return null;
  return Number((a * 10_000n) / b) / 10_000;
}

// ---------------------------------------------------------------- collections

/** How a bid climbs: the fields of `BuybackEngine.bids` that decide it, and `DOUBLING_TIME`. */
export interface Climb {
  /** What the bid paid at `lastReset`. A new bid opens at 0.0001 ETH. */
  fromPrice: bigint;
  /** Up to here the bid doubles every `doublingTime`. */
  basePrice: bigint;
  /** From there on it climbs by this share of the base a day, up to `maxPrice`. */
  growthBpsPerDay: bigint;
  maxPrice: bigint;
  lastReset: bigint;
  doublingTime: bigint;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/**
 * The first second at which `BuybackEngine.curvePrice` is at least `price`, if nothing restarts the climb
 * before; null if it never gets there. Mirrors `_climb`, where each doubling is a straight line.
 */
export function climbReaches(c: Climb, price: bigint): bigint | null {
  if (price <= c.fromPrice) return c.lastReset;
  if (price > c.maxPrice || c.fromPrice === 0n) return null;
  const fast = price < c.basePrice ? price : c.basePrice;
  let at = c.lastReset;
  let from = c.fromPrice;
  for (; from * 2n <= fast; from *= 2n) at += c.doublingTime;
  if (from < fast) at += ceilDiv((fast - from) * c.doublingTime, from);
  if (price <= c.basePrice) return at;
  if (c.growthBpsPerDay === 0n) return null;
  return at + ceilDiv((price - c.basePrice) * BPS * DAY, c.basePrice * c.growthBpsPerDay);
}

export interface CollectionInput extends Climb {
  collection: Address;
  now: bigint;
  budget: bigint;
  curvePrice: bigint;
  currentBid: bigint;
  stepDownBps: bigint;
  active: boolean;
  /** Stopped with `pauseBid`: nobody but the protocol owner can let the bid run again. */
  onHold: boolean;
  fillable: boolean;
  /** When the last token was sold into the bid. Null: none has been. */
  lastFillAt: bigint | null;
  /** Floor from the sales oracle and the push oracle, where they have one. */
  salesFloor: bigint | null;
  pushFloor: bigint | null;
}

export interface CollectionFigures {
  collection: Address;
  active: boolean;
  onHold: boolean;
  budgetWei: bigint;
  curvePriceWei: bigint;
  currentBidWei: bigint;
  /** The budget, not the curve, sets the bid: the engine cannot pay what the curve asks. */
  budgetLimited: boolean;
  /**
   * How long the bid has stood at its budget; null while the budget does not limit it. No money has arrived
   * in that time, since any would have restarted the climb.
   */
  secondsAtBudget: bigint | null;
  /** Until the curve reaches the base, for a bid that is still on its way up to it. Null for any other. */
  secondsToBase: bigint | null;
  /**
   * Budget in units of the bid the engine would pay if the budget did not limit it, or of the base while
   * the bid is still on its way up to it. Above 3: curve too slow.
   */
  budgetInBids: number | null;
  secondsSinceLastFill: bigint | null;
  fillable: boolean;
  basePriceWei: bigint;
  maxPriceWei: bigint;
  maxPriceOverBase: number | null;
  curveAtMaxPrice: boolean;
  growthBpsPerDay: bigint;
  stepDownBps: bigint;
  salesFloorWei: bigint | null;
  pushFloorWei: bigint | null;
  maxPriceOverFloor: number | null;
  bidOverFloor: number | null;
}

export function collectionFigures(c: CollectionInput): CollectionFigures {
  const floor = c.pushFloor ?? c.salesFloor;
  const budgetLimited = c.active && c.budget < c.curvePrice;
  const opening = c.active && c.curvePrice < c.basePrice;
  // the curve is above the budget now, so it has reached it, and it stops for nothing but `maxPrice`
  const atBudgetSince = budgetLimited ? climbReaches(c, c.budget) : null;
  const atBaseFrom = opening ? climbReaches(c, c.basePrice) : null;
  return {
    collection: c.collection,
    active: c.active,
    onHold: c.onHold,
    budgetWei: c.budget,
    curvePriceWei: c.curvePrice,
    currentBidWei: c.currentBid,
    budgetLimited,
    secondsAtBudget: atBudgetSince === null ? null : c.now - atBudgetSince,
    secondsToBase: atBaseFrom === null ? null : atBaseFrom - c.now,
    budgetInBids: ratio(c.budget, opening ? c.basePrice : c.curvePrice),
    secondsSinceLastFill: c.lastFillAt === null ? null : c.now - c.lastFillAt,
    fillable: c.fillable,
    basePriceWei: c.basePrice,
    maxPriceWei: c.maxPrice,
    maxPriceOverBase: ratio(c.maxPrice, c.basePrice),
    curveAtMaxPrice: c.active && c.maxPrice !== 0n && c.curvePrice >= c.maxPrice,
    growthBpsPerDay: c.growthBpsPerDay,
    stepDownBps: c.stepDownBps,
    salesFloorWei: c.salesFloor,
    pushFloorWei: c.pushFloor,
    maxPriceOverFloor: floor === null ? null : ratio(c.maxPrice, floor),
    bidOverFloor: floor === null ? null : ratio(c.currentBid, floor),
  };
}

export function assessCollection(f: CollectionFigures, budgetInBidsWarn: number, atBudgetWarnSeconds: bigint): Finding[] {
  const out: Finding[] = [];
  const data = { collection: f.collection };
  if (f.onHold) {
    out.push(warn("bid_on_hold", `${f.collection}: the floor bid is on hold: it was stopped with pauseBid, and only the protocol owner can let it run again`, data));
    return out;
  }
  if (!f.active) {
    out.push(info("bid_inactive", `${f.collection}: the floor bid is not active`, data));
    return out;
  }
  // below its base the bid doubles every few hours: nothing about that is slow, however far it has to go
  if (f.secondsToBase === null && f.budgetInBids !== null && f.budgetInBids > budgetInBidsWarn) {
    out.push(warn("budget_idle", `${f.collection}: the budget is ${f.budgetInBids.toFixed(2)} bids deep; above ${budgetInBidsWarn} the curve is too slow for the fee inflow`, data));
  }
  if (f.curveAtMaxPrice && !f.budgetLimited) {
    out.push(warn("curve_at_max_price", `${f.collection}: the bid curve has reached maxPrice (${eth(f.maxPriceWei)}); maxPrice is now the only limit on what the engine pays`, data));
  }
  if (f.bidOverFloor !== null && f.bidOverFloor > 1.02) {
    out.push(warn("bid_above_floor", `${f.collection}: the bid is ${f.bidOverFloor.toFixed(3)} times the oracle floor`, data));
  }
  if (f.secondsAtBudget !== null) {
    const stood = duration(f.secondsAtBudget);
    const message = f.fillable
      ? `the bid has stood at its budget of ${eth(f.budgetWei)} for ${stood}; it can only climb when money arrives`
      : `nobody can sell: the budget is down to ${eth(f.budgetWei)}, and no money has arrived for ${stood}`;
    // anyone can open a bid, and one that nobody has ever put money behind has let nobody down
    const funded = f.fillable || f.secondsSinceLastFill !== null;
    out.push((funded && f.secondsAtBudget >= atBudgetWarnSeconds ? warn : info)("budget_limited", `${f.collection}: ${message}`, data));
  }
  return out;
}

// ---------------------------------------------------------------- games

export interface GamesInput {
  bankroll: bigint;
  reserved: bigint;
  /** Wagers of the open bets, which the contract also holds. Null on a deployment that does not track them. */
  openWagers: bigint | null;
  balance: bigint;
  minBet: bigint;
  maxWagerBps: bigint;
  maxExposureBps: bigint;
  maxTotalExposureBps: bigint;
}

export interface GamesFigures {
  bankrollWei: bigint;
  reservedWei: bigint;
  /** Reserved as a share of all house funds, in bps; new bets stop at `reservedCapBps`. */
  reservedShareBps: bigint;
  reservedCapBps: bigint;
  largestWagerWei: bigint;
  largestExposureWei: bigint;
  minBetWei: bigint;
  openWagersWei: bigint | null;
  balanceWei: bigint;
}

export function gamesFigures(g: GamesInput): GamesFigures {
  const funds = g.bankroll + g.reserved;
  return {
    bankrollWei: g.bankroll,
    reservedWei: g.reserved,
    reservedShareBps: funds === 0n ? 0n : (g.reserved * BPS) / funds,
    reservedCapBps: g.maxTotalExposureBps,
    largestWagerWei: (g.bankroll * g.maxWagerBps) / BPS,
    largestExposureWei: (g.bankroll * g.maxExposureBps) / BPS,
    minBetWei: g.minBet,
    openWagersWei: g.openWagers,
    balanceWei: g.balance,
  };
}

export function assessGames(f: GamesFigures): Finding[] {
  const out: Finding[] = [];
  const accounted = f.bankrollWei + f.reservedWei + (f.openWagersWei ?? 0n);
  if (f.balanceWei < accounted) {
    out.push(error("games_insolvent", `Games holds ${eth(f.balanceWei)} but accounts for ${eth(accounted)} of bankroll, reserve and open wagers`));
  }
  if (f.largestWagerWei < f.minBetWei) {
    out.push(warn("games_no_bets_possible", `the largest allowed wager (${eth(f.largestWagerWei)}) is below minBet (${eth(f.minBetWei)}): no bet can be placed`));
  }
  if (f.reservedCapBps !== 0n && f.reservedShareBps * 10n >= f.reservedCapBps * 9n) {
    out.push(warn("games_reserve_near_cap", `open bets reserve ${Number(f.reservedShareBps) / 100}% of house funds; new bets stop at ${Number(f.reservedCapBps) / 100}%`));
  }
  return out;
}

// ---------------------------------------------------------------- randomness

export interface Waiting {
  kind: "vaultRaffle" | "lottery" | "ticketRaffle" | "bet";
  id: bigint;
  since: bigint;
}

export interface VrfFigures {
  waiting: { kind: Waiting["kind"]; count: number; oldestSeconds: bigint | null }[];
  total: number;
}

/** What can wait for randomness, and the contract it belongs to. */
const WAITING_AT = [
  ["vaultRaffle", "vaultRaffle"],
  ["lottery", "lottery"],
  ["ticketRaffle", "ticketRaffle"],
  ["bet", "games"],
] as const;

export function vrfFigures(waiting: Waiting[], now: bigint, kinds: Waiting["kind"][] = WAITING_AT.map(([kind]) => kind)): VrfFigures {
  return {
    total: waiting.length,
    waiting: kinds.map((kind) => {
      const of = waiting.filter((w) => w.kind === kind);
      const oldest = of.reduce<bigint | null>((min, w) => (min === null || w.since < min ? w.since : min), null);
      return { kind, count: of.length, oldestSeconds: oldest === null ? null : now - oldest };
    }),
  };
}

export function assessVrf(waiting: Waiting[], now: bigint, warnSeconds: bigint): Finding[] {
  return waiting
    .filter((w) => now - w.since >= warnSeconds)
    .map((w) =>
      warn("randomness_late", `${w.kind} ${w.id} has waited ${duration(now - w.since)} for randomness`, {
        kind: w.kind,
        id: w.id,
        waitedSeconds: now - w.since,
      }),
    );
}

export interface ProviderInput {
  consumer: "vaultRaffle" | "games" | "ticketRaffle" | "lottery";
  consumerAddress: Address;
  /** Null when the deployment file names none: then only what the provider is can be checked. */
  expected: Address | null;
  actual: Address;
  /** `consumer()` and `coordinator()` of the provider, if it answers like the Chainlink adapter. */
  adapterConsumer: Address | null;
  adapterCoordinator: Address | null;
}

export function assessProviders(providers: ProviderInput[], chainId: number): Finding[] {
  const out: Finding[] = [];
  for (const p of providers) {
    const data = { consumer: p.consumer, expected: p.expected, actual: p.actual };
    if (p.expected !== null && !isAddressEqual(p.actual, p.expected)) {
      out.push(error("randomness_provider_changed", `${p.consumer}.randomness() is ${p.actual}, expected ${p.expected}`, data));
      continue;
    }
    if (chainId === 31337) continue; // a local chain uses the mock on purpose
    if (p.adapterConsumer === null || p.adapterCoordinator === null) {
      out.push(error("randomness_provider_not_vrf", `${p.consumer}.randomness() ${p.actual} does not answer like the Chainlink VRF adapter; with a mock, whoever calls it picks the number`, data));
    } else if (!isAddressEqual(p.adapterConsumer, p.consumerAddress)) {
      out.push(error("randomness_provider_wrong_consumer", `the VRF adapter of ${p.consumer} serves ${p.adapterConsumer}, not ${p.consumerAddress}`, data));
    }
  }
  return out;
}

// ---------------------------------------------------------------- ownership

export interface OwnerInput {
  contract: string;
  owner: Address | null;
  pendingOwner: Address | null;
  /** The owner seen on the previous run, if the cache has one. */
  previous: Address | null;
}

export function assessOwners(owners: OwnerInput[], expected: Address, keeper: Address | null): Finding[] {
  const out: Finding[] = [];
  for (const o of owners) {
    if (o.owner === null) continue;
    const data = { contract: o.contract, owner: o.owner, expected, pendingOwner: o.pendingOwner, previous: o.previous };
    if (o.previous !== null && !isAddressEqual(o.previous, o.owner)) {
      out.push(error("owner_changed", `${o.contract}.owner() changed from ${o.previous} to ${o.owner}`, data));
    } else if (!isAddressEqual(o.owner, expected)) {
      if (o.pendingOwner !== null && isAddressEqual(o.pendingOwner, expected)) {
        out.push(warn("ownership_handover_pending", `${o.contract} is still owned by ${o.owner}; ${expected} has not accepted ownership yet`, data));
      } else {
        out.push(error("owner_unexpected", `${o.contract}.owner() is ${o.owner}, expected ${expected}`, data));
      }
    }
    if (o.pendingOwner !== null && !isAddressEqual(o.pendingOwner, zeroAddress) && !isAddressEqual(o.pendingOwner, expected)) {
      out.push(warn("ownership_transfer_started", `${o.contract} has a pending owner ${o.pendingOwner}`, data));
    }
    if (keeper !== null && isAddressEqual(o.owner, keeper)) {
      out.push(warn("keeper_is_owner", `the keeper's key owns ${o.contract}; the keeper needs no owner rights and should use a key that has none`, data));
    }
  }
  return out;
}

// ---------------------------------------------------------------- fetching

interface BidStruct {
  basePrice: bigint;
  maxPrice: bigint;
  fromPrice: bigint;
  lastReset: number;
  growthBpsPerDay: number;
  stepDownBps: number;
  active: boolean;
}

/**
 * Collections that have had a bid configured, from the engine's events, plus any named in the config. The
 * same scan notes the block of each collection's last sale, which the engine does not keep.
 */
export async function fetchCollections(ctx: Ctx, head: Head): Promise<Address[]> {
  const known = new Set<Address>([...ctx.cache.data.collections.map((a) => getAddress(a)), ...ctx.config.collections]);
  if (ctx.deployment.demoCollection) known.add(ctx.deployment.demoCollection);
  const from = scanFrom(ctx.cache.scannedTo("collections"), ctx.config.startBlock);
  if (from <= head.number) {
    const logs = await getLogsChunked(ctx.client, {
      address: ctx.deployment.buybackEngine,
      events: eventsOf(ctx.abis.buybackEngine, ["BidConfigured", "Buyback"]),
      fromBlock: from,
      toBlock: head.number,
      maxRange: ctx.config.logRange,
    });
    for (const log of logs) {
      const collection = getAddress(log.args.collection as Address);
      known.add(collection);
      if (log.eventName === "Buyback") ctx.cache.data.lastFillBlock[collection] = log.blockNumber.toString();
    }
  }
  ctx.cache.data.collections = [...known];
  ctx.cache.data.scanned.collections = head.number.toString();
  return [...known].sort();
}

async function fetchCollection(ctx: Ctx, head: Head, collection: Address): Promise<CollectionInput> {
  const r = readerAt(ctx, head);
  const floor = async (oracle: Address) => (await r.tryRead<readonly [bigint, bigint]>("floorOracle", "floorPrice", [collection], oracle))?.[0] ?? null;
  const lastFillBlock = ctx.cache.data.lastFillBlock[collection];
  const [budget, curvePrice, currentBid, bid, doublingTime, fillable, onHold, lastFill, salesFloor, pushFloor] = await Promise.all([
    r.read<bigint>("treasury", "budgetOf", [collection]),
    r.read<bigint>("buybackEngine", "curvePrice", [collection]),
    r.read<bigint>("buybackEngine", "currentBid", [collection]),
    r.struct<BidStruct>("buybackEngine", "bids", [collection]),
    r.read<bigint>("buybackEngine", "DOUBLING_TIME"),
    r.read<boolean>("buybackEngine", "isFillable", [collection]),
    r.read<boolean>("buybackEngine", "onHold", [collection]),
    lastFillBlock === undefined ? null : ctx.client.getBlock({ blockNumber: BigInt(lastFillBlock) }),
    floor(ctx.deployment.salesFloorOracle),
    r.has("pushFloorOracle") ? floor(ctx.deployment.pushFloorOracle) : null,
  ]);
  return {
    collection,
    now: head.timestamp,
    budget,
    curvePrice,
    currentBid,
    basePrice: bid.basePrice,
    maxPrice: bid.maxPrice,
    fromPrice: bid.fromPrice,
    lastReset: BigInt(bid.lastReset),
    doublingTime,
    growthBpsPerDay: BigInt(bid.growthBpsPerDay),
    stepDownBps: BigInt(bid.stepDownBps),
    active: bid.active,
    onHold,
    fillable,
    lastFillAt: lastFill?.timestamp ?? null,
    salesFloor,
    pushFloor,
  };
}

async function fetchGames(ctx: Ctx, head: Head): Promise<GamesFigures> {
  const r = readerAt(ctx, head);
  const [bankroll, reserved, minBet, maxWagerBps, maxExposureBps, maxTotalExposureBps, openWagers, balance] = await Promise.all([
    r.read<bigint>("games", "bankroll"),
    r.read<bigint>("games", "reserved"),
    r.read<bigint>("games", "minBet"),
    r.read<bigint>("games", "maxWagerBps"),
    r.read<bigint>("games", "maxExposureBps"),
    r.read<bigint>("games", "MAX_TOTAL_EXPOSURE_BPS"),
    hasFunction(ctx.abis.games, "openWagers") ? r.read<bigint>("games", "openWagers") : null,
    ctx.client.getBalance({ address: ctx.deployment.games, blockNumber: head.number }),
  ]);
  return gamesFigures({ bankroll, reserved, openWagers, balance, minBet, maxWagerBps, maxExposureBps, maxTotalExposureBps });
}

const hasFunction = (abi: readonly { type: string; name?: string }[], name: string) =>
  abi.some((item) => item.type === "function" && item.name === name);

/** The contracts of this deployment that use randomness. */
const consumersOf = (ctx: Ctx, head: Head) => CONSUMERS.filter(([consumer]) => readerAt(ctx, head).has(consumer));

const OWNED = [
  "treasury",
  "marketplace",
  "buybackEngine",
  "vault",
  "predictionMarket",
  "points",
  "vaultRaffle",
  "games",
  "ticketRaffle",
  "lottery",
  "ipLicenseManager",
  "salesFloorOracle",
  "pushFloorOracle",
] as const;

const CONSUMERS = [
  ["vaultRaffle", "randomness"],
  ["games", "gamesRandomness"],
  ["ticketRaffle", "ticketRaffleRandomness"],
  ["lottery", "lotteryRandomness"],
] as const;

export async function runMonitor(ctx: Ctx, head: Head): Promise<TaskReport> {
  const r = readerAt(ctx, head);
  const { config, deployment, log } = ctx;
  const findings: Finding[] = [];
  const now = head.timestamp;
  // the name of the full list on purpose: nothing below may ask a contract this deployment does not have
  const CONSUMERS = consumersOf(ctx, head);

  // collections
  const collections = await fetchCollections(ctx, head);
  const figures = (await r.map(collections, (c) => fetchCollection(ctx, head, c))).map(collectionFigures);
  for (const f of figures) {
    log.event("info", "monitor.collection", { ...f });
    findings.push(...assessCollection(f, config.budgetInBidsWarn, config.atBudgetWarnSeconds));
  }

  // games
  const games = r.has("games") ? await fetchGames(ctx, head) : null;
  if (games !== null) {
    log.event("info", "monitor.games", { ...games });
    findings.push(...assessGames(games));
  }

  // randomness: what is waiting, and who provides it
  const [vaultRaffles, rounds, ticketRaffles, bets] = await Promise.all([
    r.has("vaultRaffle") ? fetchVaultRaffles(ctx, head) : [],
    r.has("lottery") ? fetchLotteryRounds(ctx, head) : [],
    r.has("ticketRaffle") ? fetchTicketRaffles(ctx, head, false) : [],
    r.has("games") ? fetchOpenBets(ctx, head) : [],
  ]);
  const waiting: Waiting[] = [
    ...vaultRaffles.filter((x) => x.status === VR.Drawing).map((x) => ({ kind: "vaultRaffle" as const, id: x.id, since: x.requestedAt })),
    ...rounds.filter((x) => x.status === LOT.Drawing).map((x) => ({ kind: "lottery" as const, id: x.id, since: x.requestedAt })),
    ...ticketRaffles.filter((x) => x.status === TR.Drawing).map((x) => ({ kind: "ticketRaffle" as const, id: x.id, since: x.requestedAt })),
    ...bets.map((x) => ({ kind: "bet" as const, id: x.requestId, since: x.placedAt })),
  ];
  const kinds = WAITING_AT.filter(([, contract]) => CONSUMERS.some(([consumer]) => consumer === contract)).map(([kind]) => kind);
  const vrf = vrfFigures(waiting, now, kinds);
  log.event("info", "monitor.randomness", { ...vrf });
  findings.push(...assessVrf(waiting, now, config.vrfWarnSeconds));

  const providers = await Promise.all(
    CONSUMERS.map(async ([consumer, key]): Promise<ProviderInput> => {
      const actual = await r.read<Address>(consumer, "randomness");
      const [adapterConsumer, adapterCoordinator] = await Promise.all([
        r.tryRead<Address>("vrfAdapter", "consumer", [], actual),
        r.tryRead<Address>("vrfAdapter", "coordinator", [], actual),
      ]);
      return {
        consumer,
        consumerAddress: deployment[consumer],
        expected: config.expectedRandomness[consumer] ?? deployment[key],
        actual,
        adapterConsumer: adapterConsumer ?? null,
        adapterCoordinator: adapterCoordinator ?? null,
      };
    }),
  );
  log.event("info", "monitor.providers", {
    providers: providers.map((p) => ({ consumer: p.consumer, randomness: p.actual, expected: p.expected, looksLikeVrfAdapter: p.adapterConsumer !== null && p.adapterCoordinator !== null })),
  });
  findings.push(...assessProviders(providers, config.chainId));

  // ownership
  const expectedOwner = config.expectedOwner ?? deployment.owner;
  const owners = await Promise.all(
    OWNED.filter((contract) => r.has(contract)).map(async (contract): Promise<OwnerInput> => {
      const [owner, pendingOwner] = await Promise.all([
        r.tryRead<Address>("ownable", "owner", [], deployment[contract]),
        r.tryRead<Address>("ownable", "pendingOwner", [], deployment[contract]),
      ]);
      const previous = ctx.cache.data.owners[contract] ?? null;
      if (owner) ctx.cache.data.owners[contract] = owner;
      return { contract, owner: owner ?? null, pendingOwner: pendingOwner ?? null, previous };
    }),
  );
  log.event("info", "monitor.owners", { expected: expectedOwner, owners: Object.fromEntries(owners.map((o) => [o.contract, o.owner])) });
  findings.push(...assessOwners(owners, expectedOwner, config.account?.address ?? null));

  // wiring the docs warn about
  if (r.has("predictionMarket") && isAddressEqual(await r.read<Address>("predictionMarket", "oracle"), deployment.salesFloorOracle)) {
    findings.push(warn("prediction_on_sales_oracle", "the PredictionMarket settles on the SalesFloorOracle, which four wash trades can move (SECURITY.md)"));
  }

  // the keeper itself
  let keeperBalance: bigint | null = null;
  if (config.account) {
    keeperBalance = await ctx.client.getBalance({ address: config.account.address });
    if (keeperBalance < config.lowBalanceWei) {
      findings.push(warn("keeper_balance_low", `the keeper holds ${eth(keeperBalance)}, below ${eth(config.lowBalanceWei)}`));
    }
  }

  return {
    task: "monitor",
    results: [],
    findings,
    wakeAt: [],
    summary: [
      ...figures.map(describeCollection),
      ...(games === null ? [] : [describeGames(games)]),
      ...(kinds.length === 0 ? [] : [`randomness: ${vrf.waiting.map((w) => `${w.count} ${w.kind}${w.oldestSeconds === null ? "" : ` (oldest ${duration(w.oldestSeconds)})`}`).join(", ")} waiting`]),
      ...(providers.length === 0 ? [] : [`providers: ${providers.map((p) => `${p.consumer} -> ${p.actual}`).join(", ")}`]),
      `owner: expected ${expectedOwner}; ${owners.filter((o) => o.owner !== null && isAddressEqual(o.owner, expectedOwner)).length} of ${owners.length} contracts match`,
    ],
    metrics: {
      collections: figures.length,
      games: games && { bankrollEth: formatEther(games.bankrollWei), reservedShareBps: games.reservedShareBps, largestWagerEth: formatEther(games.largestWagerWei) },
      waitingForRandomness: vrf.total,
      keeperBalanceWei: keeperBalance,
    },
  };
}

/** The games bankroll for the human summary. */
function describeGames(g: GamesFigures): string {
  return (
    `games: bankroll ${eth(g.bankrollWei)}, reserved ${eth(g.reservedWei)} (${Number(g.reservedShareBps) / 100}% of house funds, ` +
    `cap ${Number(g.reservedCapBps) / 100}%), largest wager ${eth(g.largestWagerWei)}`
  );
}

/** One line per collection for the human summary. */
export function describeCollection(f: CollectionFigures): string {
  const since = f.secondsSinceLastFill === null ? "never filled" : `last fill ${duration(f.secondsSinceLastFill)} ago`;
  let state = "";
  if (f.onHold) state = " (on hold)";
  else if (!f.active) state = " (not active)";
  else if (f.secondsAtBudget !== null) state = ` (at its budget for ${duration(f.secondsAtBudget)})`;
  else if (f.secondsToBase !== null) state = ` (on its way up to its base of ${eth(f.basePriceWei)}, there in ${duration(f.secondsToBase)})`;
  return (
    `${f.collection}: budget ${eth(f.budgetWei)}, curve ${eth(f.curvePriceWei)}, bid ${eth(f.currentBidWei)}` +
    `${state}, budget = ${f.budgetInBids?.toFixed(2) ?? "n/a"} bids, ${since}, ` +
    `maxPrice ${eth(f.maxPriceWei)} = ${f.maxPriceOverBase?.toFixed(2) ?? "n/a"} x base`
  );
}
