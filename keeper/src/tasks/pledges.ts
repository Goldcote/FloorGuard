// FloorPledge.flush: split the income that has arrived at a pledge, its share to the collection's floor
// and the rest to the project. Money can arrive without an event, so every pledge is looked at each time.
import { type Address, getAddress } from "viem";
import { type Ctx, type Head, carryOut, readerAt } from "../context.ts";
import { duration, eth } from "../logger.ts";
import { eventsOf, getLogsChunked, scanFrom } from "../logs.ts";
import { type Decision, type Finding, type TaskReport, emptyDecision } from "../types.ts";

export interface PledgeState {
  address: Address;
  collection: Address;
  /** What a flush would send to the floor and to the project, as `pending()` says. */
  toFloor: bigint;
  toProject: bigint;
  /** The part of `toProject` that an earlier flush could not deliver. */
  owedToProject: bigint;
  /**
   * The share in force, and an announced lower one (time 0: none). That one takes effect with the first
   * flush at or after its time, for what arrives from then on, and never by itself.
   */
  pledgeBps: bigint;
  nextPledgeBps: bigint;
  nextPledgeAt: bigint;
}

export interface PledgesState {
  now: bigint;
  pledges: PledgeState[];
  minWei: bigint;
  gasMultiple: bigint;
}

/**
 * What has arrived since the last flush. Money the project refused is not part of it: it stays in the
 * pledge whatever the keeper does, so counting it would mean flushing the same pledge for ever.
 */
export const newMoney = (p: PledgeState) => p.toFloor + p.toProject - p.owedToProject;

export function decidePledges(state: PledgesState): Decision {
  const decision = emptyDecision();
  // the most for the floor first, in case the budget does not reach for all of them
  for (const p of [...state.pledges].sort((a, b) => (a.toFloor === b.toFloor ? 0 : a.toFloor > b.toFloor ? -1 : 1))) {
    decision.findings.push(...assessPledge(p, state.now));
    // a pledge of zero sends the floor nothing: splitting it is the project's own business
    if (p.toFloor === 0n || newMoney(p) < state.minWei) continue;
    decision.actions.push({
      task: "pledges",
      contract: "floorPledge",
      at: p.address,
      functionName: "flush",
      args: [],
      reason: `${eth(newMoney(p))} has arrived, ${eth(p.toFloor)} of it for the floor of ${p.collection}`,
      // Measured on the floor's part, which is what the gas is spent for. Anyone can create a pledge: on
      // the whole amount, a pledge of 0.01% could be fed the same ETH again and again at the keeper's cost.
      worth: { wei: p.toFloor, times: state.gasMultiple },
    });
  }
  return decision;
}

const percent = (bps: bigint) => `${Number(bps) / 100}%`;

/** What people watching a collection may want to know about its pledges. Nothing here is a fault. */
export function assessPledge(p: PledgeState, now: bigint): Finding[] {
  const out: Finding[] = [];
  const info = (code: string, message: string, data: Record<string, unknown>) =>
    out.push({ task: "pledges", level: "info", code, message, data: { pledge: p.address, collection: p.collection, ...data } });
  if (p.nextPledgeAt !== 0n) {
    const when = now < p.nextPledgeAt ? `the first flush after another ${duration(p.nextPledgeAt - now)}` : "the next flush";
    info("pledge_lowering", `the pledge ${p.address} to ${p.collection} goes down from ${percent(p.pledgeBps)} to ${percent(p.nextPledgeBps)} with ${when}`, {
      pledgeBps: p.pledgeBps,
      nextPledgeBps: p.nextPledgeBps,
      nextPledgeAt: p.nextPledgeAt,
    });
  }
  if (p.owedToProject !== 0n) {
    info(
      "pledge_undelivered",
      `the project behind the pledge ${p.address} could not be paid ${eth(p.owedToProject)}; it can collect it with withdraw()`,
      { owedToProject: p.owedToProject },
    );
  }
  return out;
}

/** Every pledge the factory has created. The log scan resumes from the cache. */
async function fetchPledgeAddresses(ctx: Ctx, head: Head): Promise<Address[]> {
  const { cache, config } = ctx;
  const known = new Set(cache.data.pledges.map((a) => getAddress(a)));
  const from = scanFrom(cache.scannedTo("pledges"), config.startBlock);
  if (from <= head.number) {
    const logs = await getLogsChunked(ctx.client, {
      address: ctx.deployment.floorPledgeFactory,
      events: eventsOf(ctx.abis.floorPledgeFactory, ["PledgeCreated"]),
      fromBlock: from,
      toBlock: head.number,
      maxRange: config.logRange,
    });
    for (const log of logs) known.add(getAddress(log.args.pledge as Address));
  }
  cache.data.pledges = [...known];
  cache.data.scanned.pledges = head.number.toString();
  return [...known];
}

/** The pledges with something to say: money in them, or a lowering. */
async function fetchPledges(ctx: Ctx, head: Head, addresses: Address[]): Promise<PledgeState[]> {
  const r = readerAt(ctx, head);
  const states = await r.map(addresses, async (address): Promise<PledgeState | null> => {
    const [pending, nextPledgeAt] = await Promise.all([
      r.tryRead<readonly [bigint, bigint]>("floorPledge", "pending", [], address),
      r.tryRead<number>("floorPledge", "nextPledgeAt", [], address),
    ]);
    // a pledge from a block that a reorg has replaced
    if (pending === undefined || nextPledgeAt === undefined) return null;
    const [toFloor, toProject] = pending;
    if (toFloor + toProject === 0n && nextPledgeAt === 0) return null;
    const [collection, owedToProject, pledgeBps, nextPledgeBps] = await Promise.all([
      r.read<Address>("floorPledge", "collection", [], address),
      r.read<bigint>("floorPledge", "owedToProject", [], address),
      r.read<number>("floorPledge", "pledgeBps", [], address),
      r.read<number>("floorPledge", "nextPledgeBps", [], address),
    ]);
    return {
      address,
      collection,
      toFloor,
      toProject,
      owedToProject,
      pledgeBps: BigInt(pledgeBps),
      nextPledgeBps: BigInt(nextPledgeBps),
      nextPledgeAt: BigInt(nextPledgeAt),
    };
  });
  return states.filter((state): state is PledgeState => state !== null);
}

export async function runPledges(ctx: Ctx, head: Head): Promise<TaskReport> {
  const { config } = ctx;
  const addresses = await fetchPledgeAddresses(ctx, head);
  const pledges = await fetchPledges(ctx, head, addresses);
  const decision = decidePledges({ now: head.timestamp, pledges, minWei: config.pledgeMinWei, gasMultiple: config.pledgeGasMultiple });
  const report = await carryOut(ctx, "pledges", decision);
  report.metrics = {
    pledges: addresses.length,
    waitingForFloorWei: pledges.reduce((sum, p) => sum + p.toFloor, 0n),
  };
  return report;
}
