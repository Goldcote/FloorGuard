// A stand-in for OpenSea's API on this machine. The orders in it are made up; the shape of the answers is
// that of the real ones OpenSea keeps as test data for its own SDK (github.com/ProjectOpenSea/opensea-sdk,
// test/fixtures/fulfillment): amounts and times as decimal text, addresses in lower case.
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Address, type Hex, hashStruct, hashTypedData, toHex } from "viem";
import type { LocalAccount } from "viem/accounts";
import { type AdvancedOrder, type OrderParameters, SEAPORT } from "../src/seaport.ts";

// ------------------------------------------------------------------ what a seller signs

const ORDER_TYPES = {
  OrderComponents: [
    { name: "offerer", type: "address" },
    { name: "zone", type: "address" },
    { name: "offer", type: "OfferItem[]" },
    { name: "consideration", type: "ConsiderationItem[]" },
    { name: "orderType", type: "uint8" },
    { name: "startTime", type: "uint256" },
    { name: "endTime", type: "uint256" },
    { name: "zoneHash", type: "bytes32" },
    { name: "salt", type: "uint256" },
    { name: "conduitKey", type: "bytes32" },
    { name: "counter", type: "uint256" },
  ],
  OfferItem: [
    { name: "itemType", type: "uint8" },
    { name: "token", type: "address" },
    { name: "identifierOrCriteria", type: "uint256" },
    { name: "startAmount", type: "uint256" },
    { name: "endAmount", type: "uint256" },
  ],
  ConsiderationItem: [
    { name: "itemType", type: "uint8" },
    { name: "token", type: "address" },
    { name: "identifierOrCriteria", type: "uint256" },
    { name: "startAmount", type: "uint256" },
    { name: "endAmount", type: "uint256" },
    { name: "recipient", type: "address" },
  ],
} as const;

/** Seaport's order hash, for a seller who has never cancelled their orders (counter 0). */
export function orderHash(p: OrderParameters): Hex {
  return hashStruct({ types: ORDER_TYPES, primaryType: "OrderComponents", data: { ...p, counter: 0n } });
}

export function signingHash(p: OrderParameters, chainId: number): Hex {
  const domain = { name: "Seaport", version: "1.6", chainId, verifyingContract: SEAPORT };
  return hashTypedData({ domain, types: ORDER_TYPES, primaryType: "OrderComponents", message: { ...p, counter: 0n } });
}

export async function signOrder(order: AdvancedOrder, seller: LocalAccount, chainId: number): Promise<AdvancedOrder> {
  return { ...order, signature: await seller.sign!({ hash: signingHash(order.parameters, chainId) }) };
}

// ------------------------------------------------------------------ how OpenSea writes it

const lower = (address: Address) => address.toLowerCase();
/** What a buyer pays: the sum over everyone the order pays. */
export const priceOf = (p: OrderParameters) => p.consideration.reduce((sum, item) => sum + item.startAmount, 0n);

/** One entry of `GET /api/v2/listings/collection/{slug}/best`. */
export function listingEntry(order: AdvancedOrder, over: Record<string, unknown> = {}) {
  const p = order.parameters;
  const price = { currency: "ETH", decimals: 18, value: priceOf(p).toString() };
  return {
    order_hash: orderHash(p),
    chain: "ethereum",
    protocol_address: lower(SEAPORT),
    price: { current: price },
    price_per_item: price,
    remaining_quantity: 1,
    status: "ACTIVE",
    type: "basic",
    asset: { contract: lower(p.offer[0]!.token), identifier: p.offer[0]!.identifierOrCriteria.toString() },
    ...over,
  };
}

function transaction(order: AdvancedOrder, chainId: number, call: string, input: unknown) {
  const value = priceOf(order.parameters);
  return {
    protocol: "seaport1.6",
    fulfillment_data: {
      transaction: { function: call, chain: chainId, to: lower(SEAPORT), value: value.toString(), value_hex: toHex(value), input_data: input },
      orders: [{ parameters: { ...wireParameters(order.parameters), counter: "0" }, signature: order.signature }],
    },
  };
}

function wireParameters(p: OrderParameters) {
  const item = (i: OrderParameters["offer"][number]) => ({
    itemType: i.itemType,
    token: lower(i.token),
    identifierOrCriteria: i.identifierOrCriteria.toString(),
    startAmount: i.startAmount.toString(),
    endAmount: i.endAmount.toString(),
  });
  return {
    offerer: lower(p.offerer),
    zone: lower(p.zone),
    offer: p.offer.map(item),
    consideration: p.consideration.map((i) => ({ ...item(i), recipient: lower(i.recipient) })),
    orderType: p.orderType,
    startTime: p.startTime.toString(),
    endTime: p.endTime.toString(),
    zoneHash: p.zoneHash,
    salt: p.salt.toString(),
    conduitKey: p.conduitKey,
    totalOriginalConsiderationItems: p.totalOriginalConsiderationItems.toString(),
  };
}

const OPENSEA_CONDUIT_KEY = "0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000";

/** An answer of `POST /api/v2/listings/fulfillment_data` that buys through `fulfillAdvancedOrder`. */
export function advancedAnswer(order: AdvancedOrder, fulfiller: Address, chainId = 1) {
  return transaction(
    order,
    chainId,
    "fulfillAdvancedOrder(((address,address,(uint8,address,uint256,uint256,uint256)[],(uint8,address,uint256,uint256,uint256,address)[],uint8,uint256,uint256,bytes32,uint256,bytes32,uint256),uint120,uint120,bytes,bytes),(uint256,uint8,uint256,uint256,bytes32[])[],bytes32,address)",
    {
      advancedOrder: { parameters: wireParameters(order.parameters), numerator: 1, denominator: 1, signature: order.signature, extraData: order.extraData },
      criteriaResolvers: [],
      fulfillerConduitKey: OPENSEA_CONDUIT_KEY,
      recipient: lower(fulfiller),
    },
  );
}

/** The same through `fulfillOrder`, the full order without an amount and extra data. */
export function orderAnswer(order: AdvancedOrder, chainId = 1) {
  return transaction(order, chainId, "fulfillOrder", {
    order: { parameters: wireParameters(order.parameters), signature: order.signature },
    fulfillerConduitKey: OPENSEA_CONDUIT_KEY,
  });
}

/** The same through `fulfillBasicOrder_efficient_6GL6yc`, as OpenSea answers for most plain listings. */
export function basicAnswer(order: AdvancedOrder, chainId = 1) {
  const p = order.parameters;
  const [toSeller, ...others] = p.consideration;
  return transaction(
    order,
    chainId,
    "fulfillBasicOrder_efficient_6GL6yc((address,uint256,uint256,address,address,address,uint256,uint256,uint8,uint256,uint256,bytes32,uint256,bytes32,bytes32,uint256,(uint256,address)[],bytes))",
    {
      parameters: {
        considerationToken: toSeller!.token,
        considerationIdentifier: "0",
        considerationAmount: toSeller!.startAmount.toString(),
        offerer: lower(p.offerer),
        zone: lower(p.zone),
        offerToken: lower(p.offer[0]!.token),
        offerIdentifier: p.offer[0]!.identifierOrCriteria.toString(),
        offerAmount: p.offer[0]!.startAmount.toString(),
        basicOrderType: p.orderType,
        startTime: p.startTime.toString(),
        endTime: p.endTime.toString(),
        zoneHash: p.zoneHash,
        salt: p.salt.toString(),
        offererConduitKey: p.conduitKey,
        fulfillerConduitKey: OPENSEA_CONDUIT_KEY,
        totalOriginalAdditionalRecipients: (p.totalOriginalConsiderationItems - 1n).toString(),
        additionalRecipients: others.map((i) => ({ amount: i.startAmount.toString(), recipient: lower(i.recipient) })),
        signature: order.signature,
      },
    },
  );
}

// ------------------------------------------------------------------ the server

export interface Received {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown> | null;
}

export type Answer = (received: Received, response: ServerResponse) => void;

/** Answer with JSON. */
export const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Answer => (_, response) => {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
};

export class FakeOpenSea {
  readonly received: Received[] = [];
  /** Path, up to the query, to answer. Anything else is a 404. */
  readonly answers = new Map<string, Answer>();
  private readonly server: Server;

  private constructor(server: Server) {
    this.server = server;
  }

  static async start(): Promise<FakeOpenSea> {
    const server = createServer();
    const fake = new FakeOpenSea(server);
    server.on("request", async (request: IncomingMessage, response: ServerResponse) => {
      let text = "";
      for await (const part of request) text += part;
      const received = { method: request.method!, path: request.url!, headers: request.headers, body: text ? JSON.parse(text) : null };
      fake.received.push(received);
      const answer = fake.answers.get(received.path.split("?")[0]!) ?? json({ errors: ["not found"], codes: ["NOT_FOUND"] }, 404);
      answer(received, response);
    });
    // any free port, and reachable from this machine only
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return fake;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Paths asked for so far, for checking what was asked and how often. */
  get paths(): string[] {
    return this.received.map((r) => `${r.method} ${r.path}`);
  }

  /** List orders of one collection, named `slug`, and hand each of them out when it is asked for by its hash. */
  list(collection: Address, slug: string, orders: AdvancedOrder[], answer: (order: AdvancedOrder, fulfiller: Address) => unknown, chain = "ethereum"): void {
    this.answers.set(`/api/v2/chain/${chain}/contract/${collection}`, json({ address: lower(collection), chain, collection: slug, contract_standard: "erc721", name: slug }));
    this.answers.set(`/api/v2/listings/collection/${slug}/best`, json({ listings: orders.map((o) => listingEntry(o, { chain })), next: null }));
    this.answers.set("/api/v2/listings/fulfillment_data", (received, response) => {
      const { listing, fulfiller } = received.body as { listing: { hash: Hex }; fulfiller: { address: Address } };
      const order = orders.find((o) => orderHash(o.parameters) === listing.hash);
      const found = order === undefined ? json({ errors: ["Order not found"], codes: ["ORDER_NOT_FOUND"] }, 404) : json(answer(order, fulfiller.address));
      found(received, response);
    });
  }
}
