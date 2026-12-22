// The sweep: which orders it takes, how it reads OpenSea's answers, and what one pass does. OpenSea is
// a stand-in on this machine throughout; nothing here has ever talked to the real one.
import { type Address, type Hex, decodeFunctionData, parseEther, parseGwei, recoverAddress, zeroAddress, zeroHash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Cache } from "../src/cache.ts";
import type { Ctx, Head } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { type Listing, OpenSea, OpenSeaError, readListing, readOrder } from "../src/opensea.ts";
import { type AdvancedOrder, type ConsiderationItem, SEAPORT, SEAPORT_ABI, encodeBuy, readSale } from "../src/seaport.ts";
import { Secret } from "../src/secret.ts";
import { PAUSE_SECONDS, refusal, runSweep, sweepAction, sweepTargets } from "../src/tasks/sweep.ts";
import type { Action, ActionResult } from "../src/types.ts";
import { FakeOpenSea, advancedAnswer, basicAnswer, json, listingEntry, orderAnswer, orderHash, priceOf, signOrder, signingHash } from "./fakeOpenSea.ts";
import { A, ADDRESSES, COLLECTION, SELLER, sellOrder } from "./helpers.ts";

const NOW = 1_800_000_000n;
const SWEEPER = ADDRESSES.floorSweeper;
const API_KEY = "0123456789abcdef0123456789abcdef";
// anvil's well-known development key #2
const seller = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");

const ORDER = sellOrder();
const [toSeller, fee] = ORDER.parameters.consideration as [ConsiderationItem, ConsiderationItem];
const TOKEN = ORDER.parameters.offer[0]!;

describe("which orders are plain enough to buy", () => {
  it("takes one whole ERC-721 for a fixed amount of ETH, fees included", () => {
    expect(readSale(ORDER, NOW)).toEqual({ collection: COLLECTION, tokenId: 7n, cost: parseEther("1") });
    // every signed order type, with and without a zone
    for (const orderType of [0, 1, 2, 3]) expect(readSale(sellOrder({ orderType, zone: A(9) }), NOW)).toMatchObject({ tokenId: 7n });
  });

  it("refuses everything else", () => {
    const refused = (order: AdvancedOrder, now = NOW) => (readSale(order, now) as { refused?: string }).refused;
    // what is sold
    expect(refused(sellOrder({ offer: [] }))).toMatch(/0 items/);
    expect(refused(sellOrder({ offer: [TOKEN, TOKEN] }))).toMatch(/2 items/);
    for (const itemType of [0, 1, 3, 4, 5]) expect(refused(sellOrder({ offer: [{ ...TOKEN, itemType }] })), `type ${itemType}`).toMatch(/one ERC-721/);
    expect(refused(sellOrder({ offer: [{ ...TOKEN, startAmount: 2n, endAmount: 2n }] }))).toMatch(/one ERC-721/);
    expect(refused(sellOrder({ offer: [{ ...TOKEN, startAmount: 0n }] }))).toMatch(/one ERC-721/);
    expect(refused(sellOrder({}, { numerator: 1n, denominator: 2n }))).toMatch(/part of an order/);
    expect(refused(sellOrder({}, { numerator: 2n, denominator: 2n }))).toMatch(/part of an order/);
    // on what terms
    expect(refused(sellOrder({ orderType: 4 }))).toMatch(/order type is 4/);
    expect(refused(sellOrder({ orderType: 255 }))).toMatch(/order type is 255/);
    // for what
    expect(refused(sellOrder({ consideration: [] }))).toMatch(/asks for nothing/);
    for (const [name, item] of [
      ["WETH", { ...fee, itemType: 1, token: A(0xe7) }],
      ["an NFT", { ...fee, itemType: 2, token: A(0xe7), startAmount: 1n, endAmount: 1n }],
      ["a token called ETH", { ...fee, token: A(0xe7) }],
      ["ETH with a number", { ...fee, identifierOrCriteria: 1n }],
    ] as const) {
      expect(refused(sellOrder({ consideration: [toSeller, item] })), name).toMatch(/other than ETH/);
    }
    expect(refused(sellOrder({ consideration: [{ ...toSeller, endAmount: 1n }] }))).toMatch(/changes over time/);
  });

  it("goes by the chain's clock: from the first second of a listing to the one before its last", () => {
    const { startTime, endTime } = ORDER.parameters;
    expect(readSale(ORDER, startTime - 1n)).toEqual({ refused: "it is not running now" });
    expect(readSale(ORDER, startTime)).toMatchObject({ tokenId: 7n });
    expect(readSale(ORDER, endTime - 1n)).toMatchObject({ tokenId: 7n });
    expect(readSale(ORDER, endTime)).toEqual({ refused: "it is not running now" });
  });
});

describe("reading OpenSea's answers", () => {
  it("gets the order the seller signed out of each shape it comes in", async () => {
    const zoned = await signOrder(sellOrder({ offerer: seller.address, orderType: 2, zone: A(0x20e), zoneHash: `0x${"5a".repeat(32)}` }, { extraData: "0x00c0ffee" }), seller, 1);
    const plain = await signOrder(sellOrder({ offerer: seller.address, consideration: [{ ...toSeller, recipient: seller.address }, fee], conduitKey: `0x${"c0".repeat(32)}` }), seller, 1);
    for (const [name, order, answer] of [
      ["fulfillAdvancedOrder", zoned, advancedAnswer(zoned, SWEEPER)],
      ["fulfillOrder", plain, orderAnswer(plain)],
      ["fulfillBasicOrder", plain, basicAnswer(plain)],
    ] as const) {
      const read = readOrder(JSON.parse(JSON.stringify(answer)), 1);
      expect(read, name).toEqual(order);
      // the seller's signature covers every field: had one been misread, it would not be theirs any more
      expect(await recoverAddress({ hash: signingHash(read.parameters, 1), signature: read.signature }), name).toBe(seller.address);
    }
  });

  it("reads amounts as decimal text, in hex, or as a small number, and nothing else", () => {
    const withSalt = (salt: unknown) => {
      const answer = advancedAnswer(ORDER, SWEEPER);
      (answer.fulfillment_data.transaction.input_data as { advancedOrder: { parameters: { salt: unknown } } }).advancedOrder.parameters.salt = salt;
      return () => readOrder(answer, 1).parameters.salt;
    };
    expect(withSalt("12")()).toBe(12n);
    expect(withSalt("0x0c")()).toBe(12n);
    expect(withSalt(12)()).toBe(12n);
    expect(withSalt((2n ** 256n - 1n).toString())()).toBe(2n ** 256n - 1n);
    for (const bad of [undefined, null, "", " 12", "12.5", "-1", -1, 1.5, 2 ** 60, "1e18", "0x", "0xzz", true, [], {}, (2n ** 256n).toString(), "9".repeat(500)]) {
      expect(withSalt(bad), String(bad).slice(0, 20)).toThrow(/no usable salt/);
    }
  });

  it("refuses an answer for another market, another chain, or another price", () => {
    const change = (over: Record<string, unknown>) => {
      const answer = basicAnswer(ORDER);
      Object.assign(answer.fulfillment_data.transaction, over);
      return () => readOrder(answer, 1);
    };
    expect(change({})).not.toThrow();
    expect(change({ to: A(0xbad) })).toThrow(/not for Seaport 1.6/);
    expect(change({ to: "0x00000000000000adc04c56bf30ac9d3c0aaf14dc" })).toThrow(/not for Seaport 1.6/);
    expect(change({ to: "seaport" })).toThrow(/no usable market/);
    expect(change({ chain: 137 })).toThrow(/another chain/);
    expect(change({ chain: "1" })).toThrow(/another chain/);
    expect(change({ value: "1" })).toThrow(/price is not what the order asks for/);
  });

  it("refuses ways to buy it does not know, and basic orders that are not an ERC-721 for ETH", () => {
    const unknown = basicAnswer(ORDER);
    unknown.fulfillment_data.transaction.input_data = { orders: [], fulfillments: [], criteriaResolvers: [], recipient: SWEEPER };
    expect(() => readOrder(unknown, 1)).toThrow(/a way the keeper does not know/);
    for (const basicOrderType of [4, 8, 12, 16, 20, 255]) {
      const answer = basicAnswer(ORDER);
      (answer.fulfillment_data.transaction.input_data as { parameters: { basicOrderType: number } }).parameters.basicOrderType = basicOrderType;
      expect(() => readOrder(answer, 1), String(basicOrderType)).toThrow(/does not sell an ERC-721 for ETH/);
    }
    const criteria = advancedAnswer(ORDER, SWEEPER);
    (criteria.fulfillment_data.transaction.input_data as { criteriaResolvers: unknown[] }).criteriaResolvers = [{}];
    expect(() => readOrder(criteria, 1)).toThrow(/any of several tokens/);
  });

  it("fails cleanly on every answer with a field missing or of the wrong kind", () => {
    // every value anywhere in the answer, replaced one at a time
    const paths = (value: unknown, at: string[] = []): string[][] =>
      typeof value === "object" && value !== null ? Object.entries(value).flatMap(([key, v]) => [[...at, key], ...paths(v, [...at, key])]) : [];
    let refused = 0;
    for (const answer of [advancedAnswer(ORDER, SWEEPER), basicAnswer(ORDER), orderAnswer(ORDER)]) {
      const input = ["fulfillment_data", "transaction", "input_data"];
      for (const path of paths(answer.fulfillment_data.transaction.input_data, input)) {
        for (const wrong of [undefined, null, "?", { odd: 1 }, [[]], -1]) {
          const copy = JSON.parse(JSON.stringify(answer));
          const parent = path.slice(0, -1).reduce((node, key) => node[key], copy);
          parent[path.at(-1)!] = wrong;
          let read: AdvancedOrder | null = null;
          try {
            read = readOrder(copy, 1);
          } catch (error) {
            expect(error, `${path.join(".")} = ${JSON.stringify(wrong)}`).toBeInstanceOf(OpenSeaError);
            refused++;
          }
          // where it was read all the same, the field was one the keeper fills in itself
          if (read !== null) expect(read, path.join(".")).toEqual(ORDER);
        }
      }
    }
    expect(refused).toBeGreaterThan(300);
  });

  it("keeps the listings for ETH on Seaport 1.6 and drops the others", () => {
    const read = (over: Record<string, unknown>) => readListing(listingEntry(ORDER, over), COLLECTION, "ethereum");
    expect(read({})).toEqual({ orderHash: orderHash(ORDER.parameters), price: parseEther("1") });
    const price = (current: Record<string, unknown>) => ({ price: { current: { currency: "ETH", decimals: 18, value: "1", ...current } } });
    expect(read(price({ currency: "WETH" }))).toBeNull();
    expect(read(price({ currency: "USDC", decimals: 6 }))).toBeNull();
    expect(read(price({ decimals: 6 }))).toBeNull();
    expect(read({ chain: "base" })).toBeNull();
    expect(read({ protocol_address: A(1) })).toBeNull();
    expect(read({ asset: { contract: A(1), identifier: "7" } })).toBeNull();
    // the token does not have to be named: the order says it
    expect(read({ asset: null })).not.toBeNull();
    expect(read({ asset: undefined })).not.toBeNull();
    // what cannot be read is not the same as what is of no interest
    expect(() => read({ order_hash: "0x12" })).toThrow(OpenSeaError);
    expect(() => read({ price: "1 ETH" })).toThrow(OpenSeaError);
    expect(() => read(price({ value: "lots" }))).toThrow(OpenSeaError);
  });
});

describe("the connection to OpenSea", () => {
  let fake: FakeOpenSea;
  beforeAll(async () => {
    fake = await FakeOpenSea.start();
  });
  afterEach(() => {
    fake.answers.clear();
    fake.received.length = 0;
  });
  afterAll(() => fake.stop());

  const connect = (over: Partial<ConstructorParameters<typeof OpenSea>[0]> = {}) =>
    new OpenSea({ apiKey: new Secret(API_KEY), baseUrl: fake.url, chain: "ethereum", chainId: 1, timeoutMs: 500, ...over });
  const best = "/api/v2/listings/collection/apes/best";
  const listing: Listing = { orderHash: orderHash(ORDER.parameters), price: 1n };
  const failure = async (promise: Promise<unknown>): Promise<OpenSeaError> => {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OpenSeaError);
    return error as OpenSeaError;
  };

  it("asks as documented: the collection's name once, its cheapest listings, then the order for the sweeper", async () => {
    const cheap = sellOrder({ salt: 2n, consideration: [{ ...toSeller, startAmount: 5n, endAmount: 5n }] });
    fake.list(COLLECTION, "apes", [ORDER, cheap], (order) => basicAnswer(order));
    const opensea = connect();
    const listings = await opensea.cheapestListings(COLLECTION);
    expect(listings.map((l) => l.price)).toEqual([5n, parseEther("1")]);
    expect(await opensea.order(listings[1]!, SWEEPER)).toEqual(ORDER);
    await opensea.cheapestListings(COLLECTION);

    expect(fake.paths).toEqual([
      `GET /api/v2/chain/ethereum/contract/${COLLECTION}`,
      `GET ${best}?limit=20`,
      "POST /api/v2/listings/fulfillment_data",
      `GET ${best}?limit=20`,
    ]);
    expect(fake.received.every((r) => r.headers["x-api-key"] === API_KEY)).toBe(true);
    // the buyer named here is who Seaport will be called by: the sweeper, not the keeper
    expect(fake.received[2]!.body).toEqual({
      listing: { hash: orderHash(ORDER.parameters), chain: "ethereum", protocol_address: SEAPORT },
      fulfiller: { address: SWEEPER },
    });
  });

  it("does not follow a redirect, which would take the key somewhere else", async () => {
    const elsewhere = await FakeOpenSea.start();
    fake.answers.set("/api/v2/listings/fulfillment_data", (_, response) => {
      response.writeHead(307, { location: `${elsewhere.url}/api/v2/listings/fulfillment_data` }).end();
    });
    const error = await failure(connect().order(listing, SWEEPER));
    expect(error.stop).toBe(true);
    expect(elsewhere.received).toHaveLength(0);
    await elsewhere.stop();
  });

  it("gives up on an answer that is late, endless, missing, or not JSON", async () => {
    const path = "/api/v2/listings/fulfillment_data";
    fake.answers.set(path, () => {}); // never answers
    expect(await failure(connect({ timeoutMs: 100 }).order(listing, SWEEPER))).toMatchObject({ stop: true, message: expect.stringMatching(/did not answer/) });
    // a first part, and then nothing
    fake.answers.set(path, (_, response) => void response.writeHead(200).write("{"));
    expect(await failure(connect({ timeoutMs: 100 }).order(listing, SWEEPER))).toMatchObject({ stop: true });
    fake.answers.set(path, (_, response) => void response.writeHead(200).end("x".repeat(3_000_000)));
    expect(await failure(connect().order(listing, SWEEPER))).toMatchObject({ message: expect.stringMatching(/too long/) });
    fake.answers.set(path, (_, response) => void response.writeHead(200).end("<html>"));
    expect(await failure(connect().order(listing, SWEEPER))).toMatchObject({ message: expect.stringMatching(/no usable JSON/) });
    expect(await failure(connect({ baseUrl: "http://127.0.0.1:1" }).order(listing, SWEEPER))).toMatchObject({ stop: true });
  });

  it("knows which errors are about one listing and which about everything", async () => {
    for (const [status, stop] of [[400, false], [404, false], [409, false], [401, true], [403, true], [500, true], [503, true]] as const) {
      fake.answers.set("/api/v2/listings/fulfillment_data", json({ errors: ["Order not found"], codes: ["X"] }, status));
      const error = await failure(connect().order(listing, SWEEPER));
      expect(error.stop, String(status)).toBe(stop);
      expect(error.message).toContain(`${status}`);
      expect(error.message).toContain("Order not found");
    }
  });

  it("after too many requests, waits as long as it is told to before it asks again", async () => {
    let now = 1_000_000;
    const opensea = connect({ now: () => now });
    const path = "/api/v2/listings/fulfillment_data";
    fake.answers.set(path, json({ errors: ["rate limited"], codes: ["RATE_LIMITED"] }, 429, { "retry-after": "30" }));
    expect((await failure(opensea.order(listing, SWEEPER))).stop).toBe(true);
    now += 29_000;
    expect((await failure(opensea.order(listing, SWEEPER))).message).toMatch(/next try in 1s/);
    expect(fake.received).toHaveLength(1);
    now += 1_000;
    fake.answers.set(path, json(basicAnswer(ORDER)));
    expect(await opensea.order(listing, SWEEPER)).toEqual(ORDER);
    // an answer that does not say, or says something odd, means a minute; one that says a year, an hour
    for (const [header, seconds] of [[{}, 60], [{ "retry-after": "soon" }, 60], [{ "retry-after": "-5" }, 60], [{ "retry-after": "31536000" }, 3_600]] as const) {
      const other = connect({ now: () => now });
      fake.answers.set(path, json({}, 429, header as Record<string, string>));
      await failure(other.order(listing, SWEEPER));
      expect((await failure(other.order(listing, SWEEPER))).message).toMatch(new RegExp(`next try in ${seconds}s`));
    }
  });

  it("never repeats the key, and cuts what others wrote to something fit for a log", async () => {
    fake.answers.set("/api/v2/listings/fulfillment_data", json({ errors: [`bad key ${API_KEY}\u001b[31m\n${"x".repeat(5_000)}`] }, 401));
    const { message } = await failure(connect().order(listing, SWEEPER));
    expect(message).not.toContain(API_KEY);
    expect(message).toContain("(key)");
    expect(message.length).toBeLessThan(260);
    expect(message).toMatch(/^[\x20-\x7e]+$/);
  });

  it("refuses a collection name that would lead somewhere else", async () => {
    for (const slug of ["../../v2/account", "a/b", "a?b", "a#b", "..", "", "a b", 7, null, "x".repeat(300)]) {
      fake.answers.set(`/api/v2/chain/ethereum/contract/${COLLECTION}`, json({ collection: slug }));
      expect((await failure(connect().cheapestListings(COLLECTION))).message, String(slug).slice(0, 20)).toMatch(/collection name/);
    }
    expect(fake.paths.every((p) => p.startsWith("GET /api/v2/chain/ethereum/contract/"))).toBe(true);
  });

  it("does not take a list it cannot read for an empty one", async () => {
    fake.list(COLLECTION, "apes", [], () => null);
    expect(await connect().cheapestListings(COLLECTION)).toEqual([]);
    fake.answers.set(best, json({ listings: [{ odd: true }, listingEntry(ORDER)] }));
    expect(await connect().cheapestListings(COLLECTION)).toHaveLength(1);
    fake.answers.set(best, json({ listings: [{ odd: true }] }));
    expect((await failure(connect().cheapestListings(COLLECTION))).message).toMatch(/no usable/);
    fake.answers.set(best, json({ items: [] }));
    expect((await failure(connect().cheapestListings(COLLECTION))).message).toMatch(/no usable listings/);
  });
});

describe("sweep: what is worth buying", () => {
  const terms = { minProfit: parseEther("0.005"), gasCost: parseEther("0.001") };
  const target = { collection: COLLECTION, bid: parseEther("1.1"), maxCost: parseEther("1.094") };

  it("looks at open bids that leave room for profit and gas, highest first", () => {
    const bid = (n: number, eth: string, fillable = true) => ({ collection: A(n), bid: parseEther(eth), fillable });
    const targets = sweepTargets([bid(1, "0.5"), bid(2, "2"), bid(3, "3", false), bid(4, "0.006"), bid(5, "0"), bid(6, "0.0061")], terms);
    expect(targets.map((t) => t.collection)).toEqual([A(2), A(1), A(6)]);
    expect(targets[0]).toEqual({ collection: A(2), bid: parseEther("2"), maxCost: parseEther("1.994") });
    expect(targets[2]!.maxCost).toBe(parseEther("0.0001"));
  });

  it("buys only a token of that collection, at a price that leaves the profit after gas", () => {
    const sale = { collection: COLLECTION, tokenId: 7n, cost: target.maxCost };
    expect(refusal(sale, target)).toBeNull();
    expect(refusal({ ...sale, cost: target.maxCost + 1n }, target)).toMatch(/more than 1.094 ETH/);
    expect(refusal({ ...sale, collection: A(1) }, target)).toMatch(/it sells a token of/);
    expect(refusal({ refused: "it asks for nothing" }, target)).toBe("it asks for nothing");
  });

  it("always names a profit, and has the NFT sent to the sweeper", () => {
    const sale = { collection: COLLECTION, tokenId: 7n, cost: parseEther("1") };
    const action = sweepAction(target, ORDER, sale, SWEEPER, terms);
    const [purchase, minProfit] = action.args as [{ market: Address; cost: bigint; data: Hex }, bigint];
    expect(minProfit).toBe(parseEther("0.006"));
    expect(purchase).toMatchObject({ collection: COLLECTION, tokenId: 7n, market: SEAPORT, cost: parseEther("1") });
    const { args } = decodeFunctionData({ abi: SEAPORT_ABI, data: purchase.data });
    expect(args).toEqual([ORDER, [], zeroHash, SWEEPER]);
    // what may go on gas, once the simulation has told how much this sweep needs
    expect(action.worth).toEqual({ wei: parseEther("0.095"), times: 1n });
  });
});

describe("sweep: one pass", () => {
  const head: Head = { number: 100n, timestamp: NOW };
  const OTHER = A(0x07e2);
  const at = (salt: bigint, eth: string, over = {}) => sellOrder({ salt, consideration: [{ ...toSeller, startAmount: parseEther(eth), endAmount: parseEther(eth) }], ...over });
  type Status = Pick<ActionResult, "status" | "detail">;
  const SENT: Status = { status: "confirmed" };
  const GONE: Status = { status: "skipped", detail: "simulation reverted: OrderIsCancelled()" };

  /** A keeper whose chain, sender and OpenSea do as they are told. Bids are 1 ETH unless said otherwise. */
  function keeper(options: { orders?: AdvancedOrder[]; bids?: Record<Address, bigint>; collections?: Address[]; lender?: Address; results?: Status[]; order?: (listing: Listing) => Promise<AdvancedOrder>; list?: () => Promise<Listing[]> } = {}) {
    const orders = options.orders ?? [at(1n, "0.8")];
    const results = [...(options.results ?? [])];
    const executed: Action[] = [];
    const opensea = {
      cheapestListings: vi.fn(
        options.list ??
          (async (collection: Address) =>
            orders.filter((o) => o.parameters.offer[0]!.token === collection).map((o) => ({ orderHash: orderHash(o.parameters), price: priceOf(o.parameters) }))),
      ),
      order: vi.fn(options.order ?? (async (listing: Listing) => orders.find((o) => orderHash(o.parameters) === listing.orderHash)!)),
    };
    const sender = {
      gasPrice: async () => parseGwei("1"),
      execute: vi.fn(async (action: Action): Promise<ActionResult> => {
        executed.push(action);
        return { action, ...(results.shift() ?? SENT) };
      }),
    };
    const read = ({ functionName, args }: { functionName: string; args: [Address] }) => {
      const bid = (options.bids ?? {})[args[0]] ?? parseEther("1");
      if (functionName === "lender") return options.lender ?? A(0x1e2de2);
      if (functionName === "currentBid") return bid;
      if (functionName === "isFillable") return bid > 0n;
      throw new Error(`unexpected read of ${functionName}`);
    };
    const cache = new Cache(null, 1, "0x");
    const config = { sweepCollections: options.collections ?? [COLLECTION], sweepMinProfitWei: parseEther("0.005"), sweepGas: 1_000_000n, readConcurrency: 5 };
    const deployment = { ...ADDRESSES, buybackEngine: A(0xe6) };
    const ctx = { config, deployment, cache, sender, opensea, log: silentLogger, abis: {}, client: { readContract: async (q: never) => read(q) } } as unknown as Ctx;
    return { ctx, cache, opensea, sender, bought: () => executed.map((a) => (a.args[0] as { cost: bigint }).cost), pass: (h = head) => runSweep(ctx, h) };
  }

  it("buys the cheapest listing, and only one of a collection however many are below the bid", async () => {
    const k = keeper({ orders: [at(1n, "0.7"), at(2n, "0.8"), at(3n, "0.9")] });
    const report = await k.pass();
    expect(k.bought()).toEqual([parseEther("0.7")]);
    expect(k.opensea.order).toHaveBeenCalledTimes(1);
    expect(k.opensea.order.mock.calls[0]).toEqual([expect.anything(), SWEEPER]);
    expect(report.findings).toEqual([]);
  });

  it("asks for no order when nothing is cheap enough after profit and gas", async () => {
    // a bid of 1 ETH, less 0.005 profit and 1,000,000 gas at 1 gwei
    const k = keeper({ orders: [at(1n, "0.9941")] });
    const report = await k.pass();
    expect(k.opensea.order).not.toHaveBeenCalled();
    expect(report.results).toEqual([]);
    expect(report.summary![0]).toMatch(/the bid is 1 ETH, a listing may cost 0.994 ETH, the cheapest listing asks 0.9941 ETH/);
    const just = keeper({ orders: [at(1n, "0.994")] });
    await just.pass();
    expect(just.bought()).toEqual([parseEther("0.994")]);
  });

  it("tries the next listing when one cannot be bought, three at most, and does not come back to those for an hour", async () => {
    const orders = [1n, 2n, 3n, 4n, 5n].map((n) => at(n, `0.${n}`));
    const k = keeper({ orders, results: [GONE, GONE, GONE, SENT] });
    const first = await k.pass();
    expect(k.bought()).toEqual(["0.1", "0.2", "0.3"].map((e) => parseEther(e)));
    // someone else was faster: worth a note, not an alarm
    expect(first.findings.map((f) => `${f.level}:${f.code}`)).toEqual(Array(3).fill("info:simulation_reverted"));
    await k.pass({ number: 101n, timestamp: NOW + 60n });
    expect(k.bought().at(-1)).toBe(parseEther("0.4"));
    await k.pass({ number: 200n, timestamp: NOW + PAUSE_SECONDS });
    expect(k.bought().at(-1)).toBe(parseEther("0.1"));
  });

  it("stops after a sweep that was sent, waits or was refused by a budget", async () => {
    for (const result of [SENT, { status: "dry-run" }, { status: "waiting" }, { status: "skipped", detail: "would exceed the daily budget" }, { status: "pending" }] as Status[]) {
      const k = keeper({ orders: [at(1n, "0.7"), at(2n, "0.8")], results: [result] });
      await k.pass();
      expect(k.bought(), result.status).toHaveLength(1);
    }
  });

  it("leaves a collection alone for an hour after a sweep that was mined and failed", async () => {
    const k = keeper({ orders: [at(1n, "0.7"), at(2n, "0.8")], results: [{ status: "reverted", detail: "mined but reverted" }] });
    const report = await k.pass();
    expect(report.findings.map((f) => `${f.level}:${f.code}`)).toEqual(["warn:transaction_reverted"]);
    expect(k.bought()).toHaveLength(1);
    await k.pass({ number: 101n, timestamp: NOW + PAUSE_SECONDS - 1n });
    expect(k.bought()).toHaveLength(1);
    expect(k.opensea.cheapestListings).toHaveBeenCalledTimes(1);
    await k.pass({ number: 102n, timestamp: NOW + PAUSE_SECONDS });
    expect(k.bought()).toHaveLength(2);
    // over is over: nothing is kept for good
    expect(k.cache.data.sweepPausedUntil).toEqual({});
  });

  it("goes by the order, not by what the listing says", async () => {
    const dear = at(1n, "5");
    const other = at(2n, "0.5", { offer: [{ ...TOKEN, token: OTHER }] });
    const good = at(3n, "0.8");
    const byHash = new Map([dear, other, good].map((o) => [orderHash(o.parameters), o]));
    const cheap = [...byHash.keys()].map((hash) => ({ orderHash: hash, price: parseEther("0.1") }));
    const k = keeper({ list: async () => cheap, order: async (listing) => byHash.get(listing.orderHash)! });
    await k.pass();
    expect(k.bought()).toEqual([parseEther("0.8")]);
  });

  it("goes on after an error about one listing, and stops asking after one about everything", async () => {
    const orders = [at(1n, "0.7"), at(2n, "0.8"), at(3n, "0.6", { offer: [{ ...TOKEN, token: OTHER }] })];
    const error = (message: string, stop: boolean) => async (listing: Listing) => {
      if (listing.price === parseEther("0.7")) throw new OpenSeaError(message, stop);
      return orders.find((o) => orderHash(o.parameters) === listing.orderHash)!;
    };
    const one = keeper({ orders, collections: [COLLECTION, OTHER], order: error("OpenSea answered 404", false) });
    const report = await one.pass();
    expect(one.bought()).toEqual([parseEther("0.8"), parseEther("0.6")]);
    expect(report.findings.map((f) => `${f.level}:${f.code}`)).toEqual(["warn:opensea_error"]);

    const all = keeper({ orders, collections: [COLLECTION, OTHER], order: error("OpenSea answered 429", true) });
    await all.pass();
    expect(all.bought()).toEqual([]);
    expect(all.opensea.cheapestListings).toHaveBeenCalledTimes(1);
  });

  it("does not ask OpenSea about collections without an open bid", async () => {
    const k = keeper({ collections: [COLLECTION, OTHER], bids: { [COLLECTION]: 0n, [OTHER]: parseEther("0.006") } });
    const report = await k.pass();
    expect(k.opensea.cheapestListings).not.toHaveBeenCalled();
    expect(report.metrics).toMatchObject({ collections: 2, lookedUp: 0 });
  });

  it("says so when the sweeper has nobody to borrow from, instead of ever bringing ETH", async () => {
    const k = keeper({ lender: zeroAddress });
    const report = await k.pass();
    expect(report.findings.map((f) => `${f.level}:${f.code}`)).toEqual(["warn:sweep_no_lender"]);
    expect(k.opensea.cheapestListings).not.toHaveBeenCalled();
    expect(k.sender.execute).not.toHaveBeenCalled();
  });

  it("writes calldata that the market's own ABI reads back as the seller's order", async () => {
    const k = keeper();
    await k.pass();
    const action = k.sender.execute.mock.calls[0]![0];
    const { data } = action.args[0] as { data: Hex };
    expect(data).toBe(encodeBuy(at(1n, "0.8"), SWEEPER));
    expect(data.slice(0, 10)).toBe("0xe7acab24"); // cast sig of fulfillAdvancedOrder
    expect(SELLER).toBe(at(1n, "0.8").parameters.offerer);
  });
});
