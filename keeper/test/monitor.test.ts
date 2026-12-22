import { parseEther } from "viem";
import { describe, expect, it } from "vitest";
import {
  type Climb,
  type CollectionInput,
  type OwnerInput,
  type ProviderInput,
  type Waiting,
  assessCollection,
  assessGames,
  assessOwners,
  assessProviders,
  assessVrf,
  climbReaches,
  collectionFigures,
  describeCollection,
  gamesFigures,
  ratio,
  vrfFigures,
} from "../src/tasks/monitor.ts";
import { A, DAY, HOUR } from "./helpers.ts";

const NOW = 1_800_000_000n;
const e = parseEther;
const codes = (findings: { level: string; code: string }[]) => findings.map((f) => `${f.level}:${f.code}`);

describe("monitor: how a bid climbs", () => {
  // BuybackEngine._climb, transcribed
  const climb = (c: Climb, now: bigint) => {
    let elapsed = now - c.lastReset;
    if (c.fromPrice < c.basePrice) {
      let doublings = 0n;
      while (c.fromPrice << (doublings + 1n) <= c.basePrice) doublings++;
      const last = c.fromPrice << doublings;
      const untilBase = doublings * c.doublingTime + ((c.basePrice - last) * c.doublingTime + last - 1n) / last;
      if (elapsed < untilBase) {
        const price = c.fromPrice << (elapsed / c.doublingTime);
        return price + (price * (elapsed % c.doublingTime)) / c.doublingTime;
      }
      elapsed -= untilBase;
    }
    const price = c.basePrice + (c.basePrice * c.growthBpsPerDay * elapsed) / (10_000n * DAY);
    return price > c.maxPrice ? c.maxPrice : price;
  };
  const opened: Climb = { fromPrice: e("0.0001"), basePrice: e("0.9"), growthBpsPerDay: 1_000n, maxPrice: e("1.5"), lastReset: NOW, doublingTime: 6n * HOUR };

  it("finds the first second at which the curve is at a price", () => {
    const climbs: Climb[] = [
      opened,
      { ...opened, fromPrice: e("0.855"), basePrice: e("0.95") }, // after a sale
      { ...opened, fromPrice: e("0.9") }, // opened at its base
      { ...opened, basePrice: e("0.0001"), maxPrice: e("0.0002"), growthBpsPerDay: 5_000n },
      { ...opened, fromPrice: 123_456_789_012_345n, basePrice: 987_654_321_098_765_432n, growthBpsPerDay: 7n },
      { ...opened, fromPrice: e("0.45") }, // one doubling, exactly
    ];
    for (const c of climbs) {
      const span = c.maxPrice - c.fromPrice;
      const prices = [c.fromPrice + 1n, c.fromPrice * 2n, c.basePrice - 1n, c.basePrice, c.basePrice + 1n, c.maxPrice, ...[1n, 7n, 50n, 93n].map((p) => c.fromPrice + (span * p) / 100n)];
      for (const price of prices.filter((p) => p > c.fromPrice && p <= c.maxPrice)) {
        const at = climbReaches(c, price)!;
        expect(climb(c, at), `${price} at ${at - NOW}`).toBeGreaterThanOrEqual(price);
        expect(climb(c, at - 1n), `${price} just before ${at - NOW}`).toBeLessThan(price);
      }
    }
    // 0.0001 ETH to 0.9 ETH: thirteen doublings, and most of a fourteenth
    expect(climbReaches(opened, e("0.9"))! - NOW).toBe(13n * 6n * HOUR + 2_131n);
    expect(climbReaches(opened, e("0.0001"))).toBe(NOW);
    expect(climbReaches(opened, 0n)).toBe(NOW);
  });

  it("knows what it never reaches", () => {
    expect(climbReaches(opened, e("1.5") + 1n)).toBeNull();
    expect(climbReaches({ ...opened, growthBpsPerDay: 0n }, e("0.9"))).not.toBeNull();
    expect(climbReaches({ ...opened, growthBpsPerDay: 0n }, e("0.9") + 1n)).toBeNull();
    // a collection that never had a bid
    expect(climbReaches({ ...opened, fromPrice: 0n, basePrice: 0n, maxPrice: 0n }, 1n)).toBeNull();
  });
});

describe("monitor: collections", () => {
  /** Sold into two days ago, at its base again within hours, and now a good day into the slow climb. */
  const input = (over: Partial<CollectionInput> = {}): CollectionInput => ({
    collection: A(1),
    now: NOW,
    budget: e("5"),
    curvePrice: e("1"),
    currentBid: e("1"),
    basePrice: e("0.9"),
    maxPrice: e("1.5"),
    fromPrice: e("0.9"),
    lastReset: NOW - 96_000n,
    doublingTime: 6n * HOUR,
    growthBpsPerDay: 1_000n,
    stepDownBps: 500n,
    active: true,
    onHold: false,
    fillable: true,
    lastFillAt: NOW - 2n * DAY,
    salesFloor: null,
    pushFloor: null,
    ...over,
  });
  const WEEK = 7n * DAY;
  const assess = (over: Partial<CollectionInput> = {}) => assessCollection(collectionFigures(input(over)), 3, WEEK);

  it("derives the figures the economics review asks for", () => {
    const f = collectionFigures(input());
    expect(f.budgetWei).toBe(e("5"));
    expect(f.curvePriceWei).toBe(e("1"));
    expect(f.currentBidWei).toBe(e("1"));
    expect(f.budgetLimited).toBe(false);
    expect(f.secondsAtBudget).toBeNull();
    expect(f.secondsToBase).toBeNull();
    expect(f.budgetInBids).toBe(5);
    expect(f.secondsSinceLastFill).toBe(2n * DAY);
    expect(f.maxPriceOverBase).toBeCloseTo(1.6666, 3);
    expect(f.curveAtMaxPrice).toBe(false);
    expect(describeCollection(f)).toContain("bid 1 ETH, budget = 5.00 bids");
  });

  it("flags a budget more than three bids deep: the curve is too slow", () => {
    expect(codes(assess())).toEqual(["warn:budget_idle"]);
    expect(codes(assess({ budget: e("3") }))).toEqual([]);
  });

  it("finds nothing wrong with a new bid that is far below its base", () => {
    const opening = { fromPrice: e("0.0001"), curvePrice: e("0.0001"), currentBid: e("0.0001"), lastReset: NOW, lastFillAt: null };
    expect(assess(opening)).toEqual([]);
    const f = collectionFigures(input(opening));
    expect(f.secondsToBase).toBe(13n * 6n * HOUR + 2_131n);
    // 50,000 times the bid as it stands, but it will not stay there: the base is what counts
    expect(f.budgetInBids).toBe(5.5555);
    expect(describeCollection(f)).toContain("bid 0.0001 ETH (on its way up to its base of 0.9 ETH, there in 3.3d)");
    // the same just below the base, and at the base the ordinary rules begin
    expect(assess({ ...opening, curvePrice: e("0.9") - 1n, currentBid: e("0.9") - 1n, lastReset: NOW - 13n * 6n * HOUR - 2_130n })).toEqual([]);
    expect(codes(assess({ ...opening, curvePrice: e("0.9"), currentBid: e("0.9"), lastReset: NOW - 13n * 6n * HOUR - 2_131n }))).toEqual(["warn:budget_idle"]);
  });

  it("notes a bid that stands at its budget, and warns when no money has come for a week", () => {
    // the curve passed 0.4 ETH eleven doublings and 20,588 seconds after it opened
    const reached = 11n * 6n * HOUR + 20_588n;
    const at = (seconds: bigint) => ({ budget: e("0.4"), currentBid: e("0.4"), fromPrice: e("0.0001"), lastReset: NOW - reached - seconds });
    const f = collectionFigures(input(at(2n * HOUR)));
    expect(f.budgetLimited).toBe(true);
    expect(f.budgetInBids).toBe(0.4);
    expect(f.secondsAtBudget).toBe(2n * HOUR);
    expect(describeCollection(f)).toContain("bid 0.4 ETH (at its budget for 2.0h)");
    expect(codes(assess(at(2n * HOUR)))).toEqual(["info:budget_limited"]);
    expect(codes(assess(at(WEEK - 1n)))).toEqual(["info:budget_limited"]);
    const [late] = assess(at(WEEK));
    expect(late).toMatchObject({ level: "warn", code: "budget_limited", message: `${A(1)}: the bid has stood at its budget of 0.4 ETH for 7.0d; it can only climb when money arrives` });
    // money restarts the climb from the budget as it was, and the wait starts over
    expect(codes(assess({ budget: e("0.5"), currentBid: e("0.4"), curvePrice: e("0.4"), fromPrice: e("0.4"), lastReset: NOW }))).toEqual([]);
  });

  it("warns about a bid that has sold out, but not about one that nobody ever paid for", () => {
    const empty = { budget: 0n, currentBid: 0n, fillable: false, fromPrice: e("0.38"), lastReset: NOW - WEEK };
    const [soldOut] = assess({ ...empty, lastFillAt: NOW - WEEK });
    expect(soldOut).toMatchObject({ level: "warn", code: "budget_limited", message: expect.stringMatching(/nobody can sell: the budget is down to 0 ETH, and no money has arrived for 7.0d/) });
    // anyone can open a bid for any contract of their own
    expect(codes(assess({ ...empty, lastFillAt: null, lastReset: NOW - 100n * DAY }))).toEqual(["info:budget_limited"]);
  });

  it("warns about a bid on hold, and about nothing else there", () => {
    const f = collectionFigures(input({ onHold: true, active: false, currentBid: 0n, fillable: false }));
    expect(assessCollection(f, 3, WEEK)).toMatchObject([{ level: "warn", code: "bid_on_hold", message: expect.stringMatching(/only the protocol owner/) }]);
    expect(describeCollection(f)).toContain("(on hold)");
  });

  it("warns when the curve has reached maxPrice, unless the budget is what limits the bid", () => {
    const atMax = { curvePrice: e("1.5"), lastReset: NOW - 10n * DAY };
    const f = collectionFigures(input({ ...atMax, budget: e("2"), currentBid: e("1.5") }));
    expect(f.curveAtMaxPrice).toBe(true);
    expect(codes(assessCollection(f, 3, WEEK))).toEqual(["warn:curve_at_max_price"]);
    // money that arrives now does not find the bid at maxPrice, but at the budget it had
    expect(codes(assess({ ...atMax, budget: e("0.9"), currentBid: e("0.9") }))).toEqual(["warn:budget_limited"]);
  });

  it("compares the bid and maxPrice with an oracle floor when there is one", () => {
    const f = collectionFigures(input({ budget: e("2"), pushFloor: e("0.8"), salesFloor: e("2") }));
    expect(f.maxPriceOverFloor).toBe(1.875); // the push oracle is preferred
    expect(f.bidOverFloor).toBe(1.25);
    expect(codes(assessCollection(f, 3, WEEK))).toEqual(["warn:bid_above_floor"]);
    expect(collectionFigures(input()).bidOverFloor).toBeNull();
  });

  it("says never filled, and only notes an inactive bid", () => {
    const f = collectionFigures(input({ lastFillAt: null, active: false, currentBid: 0n, fillable: false }));
    expect(f.secondsSinceLastFill).toBeNull();
    expect(describeCollection(f)).toContain("(not active)");
    expect(describeCollection(f)).toContain("never filled");
    expect(codes(assessCollection(f, 3, WEEK))).toEqual(["info:bid_inactive"]);
  });

  it("ratio handles zero", () => {
    expect(ratio(1n, 0n)).toBeNull();
    expect(ratio(1n, 3n)).toBe(0.3333);
  });
});

describe("monitor: games", () => {
  const input = { bankroll: e("40"), reserved: e("10"), openWagers: e("1"), balance: e("51"), minBet: e("0.001"), maxWagerBps: 100n, maxExposureBps: 100n, maxTotalExposureBps: 2_000n };

  it("derives bankroll, reserved share and the largest wager", () => {
    const f = gamesFigures(input);
    expect(f.reservedShareBps).toBe(2_000n); // 10 of 50
    expect(f.largestWagerWei).toBe(e("0.4"));
    expect(f.largestExposureWei).toBe(e("0.4"));
    expect(codes(assessGames(f))).toEqual(["warn:games_reserve_near_cap"]);
  });

  it("is quiet for a healthy bankroll", () => {
    expect(assessGames(gamesFigures({ ...input, reserved: e("1"), balance: e("42") }))).toEqual([]);
  });

  it("warns when no bet can be placed", () => {
    const f = gamesFigures({ ...input, bankroll: e("0.05"), reserved: 0n, openWagers: 0n, balance: e("0.05") });
    expect(codes(assessGames(f))).toEqual(["warn:games_no_bets_possible"]);
    expect(gamesFigures({ ...input, bankroll: 0n, reserved: 0n }).reservedShareBps).toBe(0n);
  });

  it("raises an error when the contract holds less than it accounts for", () => {
    expect(codes(assessGames(gamesFigures({ ...input, reserved: e("1"), balance: e("41.5") })))).toEqual(["error:games_insolvent"]);
    // without openWagers tracking only bankroll and reserve are compared
    expect(assessGames(gamesFigures({ ...input, reserved: e("1"), openWagers: null, balance: e("41.5") }))).toEqual([]);
  });
});

describe("monitor: randomness", () => {
  const waiting: Waiting[] = [
    { kind: "bet", id: 4n, since: NOW - 30n },
    { kind: "bet", id: 5n, since: NOW - 2n * HOUR },
    { kind: "lottery", id: 1n, since: NOW - 700n },
  ];

  it("counts what is waiting and for how long", () => {
    const f = vrfFigures(waiting, NOW);
    expect(f.total).toBe(3);
    expect(f.waiting).toEqual([
      { kind: "vaultRaffle", count: 0, oldestSeconds: null },
      { kind: "lottery", count: 1, oldestSeconds: 700n },
      { kind: "ticketRaffle", count: 0, oldestSeconds: null },
      { kind: "bet", count: 2, oldestSeconds: 2n * HOUR },
    ]);
  });

  it("warns about anything waiting longer than the threshold", () => {
    const findings = assessVrf(waiting, NOW, 600n);
    expect(codes(findings)).toEqual(["warn:randomness_late", "warn:randomness_late"]);
    expect(findings.map((f) => f.data!.id)).toEqual([5n, 1n]);
  });

  const provider = (over: Partial<ProviderInput> = {}): ProviderInput => ({
    consumer: "games",
    consumerAddress: A(10),
    expected: A(20),
    actual: A(20),
    adapterConsumer: A(10),
    adapterCoordinator: A(30),
    ...over,
  });

  it("accepts the expected provider", () => {
    expect(assessProviders([provider()], 1)).toEqual([]);
  });

  it("raises an error when randomness() is not the expected provider", () => {
    expect(codes(assessProviders([provider({ actual: A(21) })], 1))).toEqual(["error:randomness_provider_changed"]);
    expect(codes(assessProviders([provider({ actual: A(21) })], 31337))).toEqual(["error:randomness_provider_changed"]);
  });

  it("on a public chain, raises an error for a provider that is not the VRF adapter of that consumer", () => {
    const mock = provider({ adapterConsumer: null, adapterCoordinator: null });
    expect(codes(assessProviders([mock], 1))).toEqual(["error:randomness_provider_not_vrf"]);
    expect(assessProviders([mock], 31337)).toEqual([]); // the mock is expected on a local chain
    expect(codes(assessProviders([provider({ adapterConsumer: A(11) })], 8453))).toEqual(["error:randomness_provider_wrong_consumer"]);
  });
});

describe("monitor: ownership", () => {
  const owner = (over: Partial<OwnerInput> = {}): OwnerInput => ({ contract: "vault", owner: A(1), pendingOwner: A(0), previous: null, ...over });

  it("is quiet when every owner is the expected one", () => {
    expect(assessOwners([owner(), owner({ contract: "games", previous: A(1) })], A(1), A(9))).toEqual([]);
  });

  it("raises an error when an owner is not the expected one", () => {
    expect(codes(assessOwners([owner({ owner: A(2) })], A(1), null))).toEqual(["error:owner_unexpected"]);
  });

  it("raises an error when an owner changed since the last run, even to the expected one", () => {
    const findings = assessOwners([owner({ owner: A(2), previous: A(1) })], A(1), null);
    expect(codes(findings)).toEqual(["error:owner_changed"]);
    expect(findings[0]!.message).toContain(A(1));
    expect(codes(assessOwners([owner({ owner: A(1), previous: A(2) })], A(1), null))).toEqual(["error:owner_changed"]);
  });

  it("only warns while a two-step handover to the expected owner is not accepted yet", () => {
    expect(codes(assessOwners([owner({ owner: A(5), pendingOwner: A(1) })], A(1), null))).toEqual(["warn:ownership_handover_pending"]);
  });

  it("warns about a transfer started to anyone else", () => {
    expect(codes(assessOwners([owner({ pendingOwner: A(7) })], A(1), null))).toEqual(["warn:ownership_transfer_started"]);
  });

  it("warns when the keeper's own key is an owner", () => {
    expect(codes(assessOwners([owner()], A(1), A(1)))).toEqual(["warn:keeper_is_owner"]);
  });

  it("skips contracts that have no owner()", () => {
    expect(assessOwners([owner({ owner: null, pendingOwner: null })], A(1), null)).toEqual([]);
  });
});
