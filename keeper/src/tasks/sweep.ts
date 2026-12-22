// FloorSweeper.sweep: when a collection's bid stands above its cheapest listing on OpenSea, buy that
// listing and sell it into the bid in the same transaction. The sweeper borrows the price, pays it back
// from the bid and sends the rest to the keeper. Off unless asked for.
import { type Address, isAddressEqual, zeroAddress } from "viem";
import type { Cache } from "../cache.ts";
import { type Ctx, type Head, findingsOf, readerAt } from "../context.ts";
import { eth } from "../logger.ts";
import { type Listing, type OpenSea, OpenSeaError } from "../opensea.ts";
import { type AdvancedOrder, SEAPORT, type Sale, encodeBuy, readSale } from "../seaport.ts";
import type { Action, ActionResult, Finding, TaskReport } from "../types.ts";
import { fetchCollections } from "./monitor.ts";

/** How many listings of one collection are tried in a pass, the next only if the one before cannot be bought. */
const TRIES = 3;
/**
 * How long something is left alone after it went wrong. A listing that cannot be bought would otherwise be
 * tried again in every pass, in the place of the next one. A collection is paused after a sweep that was
 * mined and failed, since each of those costs its gas.
 */
export const PAUSE_SECONDS = 3_600n;

export interface BidState {
  collection: Address;
  bid: bigint;
  /** Whether a sale into the bid would go through now: it is open, and there is money behind it. */
  fillable: boolean;
}

export interface Terms {
  /** What has to be left after gas. */
  minProfit: bigint;
  /** What a sweep is expected to cost in gas. */
  gasCost: bigint;
}

export interface Target {
  collection: Address;
  bid: bigint;
  /** The most a listing may cost, everything included. */
  maxCost: bigint;
}

/** The collections worth a look at their listings, highest bid first. */
export function sweepTargets(bids: BidState[], { minProfit, gasCost }: Terms): Target[] {
  return bids
    .filter((b) => b.fillable && b.bid > minProfit + gasCost)
    .sort((a, b) => (a.bid === b.bid ? 0 : a.bid > b.bid ? -1 : 1))
    .map(({ collection, bid }) => ({ collection, bid, maxCost: bid - minProfit - gasCost }));
}

/** Why an order must not be bought for a target, or null if it may. */
export function refusal(sale: Sale | { refused: string }, target: Target): string | null {
  if ("refused" in sale) return sale.refused;
  if (!isAddressEqual(sale.collection, target.collection)) return `it sells a token of ${sale.collection}`;
  if (sale.cost > target.maxCost) return `it costs ${eth(sale.cost)}, more than ${eth(target.maxCost)}`;
  return null;
}

export function sweepAction(target: Target, order: AdvancedOrder, sale: Sale, sweeper: Address, { minProfit, gasCost }: Terms): Action {
  return {
    task: "sweep",
    contract: "floorSweeper",
    functionName: "sweep",
    args: [
      // the sweeper is the one who buys, and the one who gets the NFT
      { collection: sale.collection, tokenId: sale.tokenId, market: SEAPORT, cost: sale.cost, data: encodeBuy(order, sweeper) },
      minProfit + gasCost,
    ],
    reason: `listed for ${eth(sale.cost)} on OpenSea, the bid is ${eth(target.bid)}`,
    // once more with the gas this very sweep needs
    worth: { wei: target.bid - sale.cost - minProfit, times: 1n },
  };
}

/** Others compete for the same listings: that one is gone, before or after sending, is not a failure. */
function sweepFindings(result: ActionResult): Finding[] {
  return findingsOf("sweep", result).map((f) => {
    if (f.code === "simulation_reverted") return { ...f, level: "info" };
    if (f.code === "transaction_reverted") return { ...f, level: "warn" };
    return f;
  });
}

export async function runSweep(ctx: Ctx, head: Head): Promise<TaskReport> {
  const { config, deployment, cache, sender, opensea } = ctx;
  const report: TaskReport = { task: "sweep", results: [], findings: [], wakeAt: [], summary: [] };
  if (opensea === null) throw new Error("the sweep has no connection to OpenSea");
  const r = readerAt(ctx, head);

  if (isAddressEqual(await r.read<Address>("floorSweeper", "lender"), zeroAddress)) {
    const message = "the FloorSweeper of this deployment has nobody to borrow from, and the keeper never sends ETH: no sweep is possible";
    report.findings.push({ task: "sweep", level: "warn", code: "sweep_no_lender", message });
    return report;
  }

  const terms: Terms = { minProfit: config.sweepMinProfitWei, gasCost: config.sweepGas * (await sender.gasPrice()) };
  const paused = new Pauses(cache, head.timestamp);
  const collections = config.sweepCollections.length > 0 ? config.sweepCollections : await fetchCollections(ctx, head);
  const bids = await r.map(collections.filter((c) => !paused.has(c)), async (collection): Promise<BidState> => {
    const [bid, fillable] = await Promise.all([
      r.read<bigint>("buybackEngine", "currentBid", [collection]),
      r.read<boolean>("buybackEngine", "isFillable", [collection]),
    ]);
    return { collection, bid, fillable };
  });
  const targets = sweepTargets(bids, terms);
  for (const target of targets) {
    if (!(await sweepOne(ctx, head, opensea, target, terms, paused, report))) break;
  }
  report.metrics = { collections: collections.length, lookedUp: targets.length, sweeper: deployment.floorSweeper };
  return report;
}

/** What is left alone for a while, by the chain's clock. Kept in the cache, where there is one. */
class Pauses {
  private readonly until: Record<string, string>;
  private readonly now: bigint;

  constructor(cache: Cache, now: bigint) {
    this.until = cache.data.sweepPausedUntil;
    this.now = now;
    for (const [key, time] of Object.entries(this.until)) if (BigInt(time) <= now) delete this.until[key];
  }

  has(key: string): boolean {
    return Object.hasOwn(this.until, key);
  }

  add(key: string): void {
    this.until[key] = (this.now + PAUSE_SECONDS).toString();
  }
}

/**
 * Look for a listing below the bid and sweep it: at most one per collection and pass, since a sale moves
 * the bid. Returns false when OpenSea cannot be asked anything more for now.
 */
async function sweepOne(ctx: Ctx, head: Head, opensea: OpenSea, target: Target, terms: Terms, paused: Pauses, report: TaskReport): Promise<boolean> {
  const { deployment, log, sender } = ctx;
  const { collection, bid, maxCost } = target;
  const failed = (error: unknown): OpenSeaError => {
    if (!(error instanceof OpenSeaError)) throw error;
    report.findings.push({ task: "sweep", level: "warn", code: "opensea_error", message: `${collection}: ${error.message}`, data: { collection } });
    return error;
  };

  let listings: Listing[];
  try {
    listings = await opensea.cheapestListings(collection);
  } catch (error) {
    return !failed(error).stop;
  }
  const cheapest = listings[0] === undefined ? "nothing is listed for ETH" : `the cheapest listing asks ${eth(listings[0].price)}`;
  report.summary?.push(`${collection}: the bid is ${eth(bid)}, a listing may cost ${eth(maxCost)}, ${cheapest}`);

  for (const listing of listings.filter((l) => l.price <= maxCost && !paused.has(l.orderHash)).slice(0, TRIES)) {
    let order: AdvancedOrder;
    try {
      order = await opensea.order(listing, deployment.floorSweeper);
    } catch (error) {
      if (failed(error).stop) return false;
      paused.add(listing.orderHash);
      continue;
    }
    const sale = readSale(order, head.timestamp);
    const why = refusal(sale, target);
    if (why !== null || "refused" in sale) {
      log.event("info", "listing_refused", { collection, orderHash: listing.orderHash, why });
      paused.add(listing.orderHash);
      continue;
    }
    const result = await sender.execute(sweepAction(target, order, sale, deployment.floorSweeper, terms));
    report.results.push(result);
    report.findings.push(...sweepFindings(result));
    if (result.status === "reverted") paused.add(collection);
    // the next one only if this one cannot be bought: it was sold, taken back, or its token cannot move
    if (!(result.status === "skipped" && result.detail?.startsWith("simulation reverted"))) return true;
    paused.add(listing.orderHash);
  }
  return true;
}
