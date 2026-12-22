// The small part of OpenSea's API (v2) that the sweep needs: the cheapest listings of a collection, and
// the signed order behind one of them.
//
//   docs.opensea.io/reference/get_best_listings_collection
//   docs.opensea.io/reference/generate_listing_fulfillment_data_v2
//
// Whatever comes back is only data. Every field is checked as it is read, the order is put together again
// from those fields, and calldata is never taken over. What a listing says about itself only decides
// whether to ask for the order; what is bought, and for how much, is read from the order.
import { type Address, type Hex, getAddress, isAddress, isAddressEqual, isHex, size, zeroAddress } from "viem";
import { type AdvancedOrder, type ConsiderationItem, ITEM, type OfferItem, SEAPORT } from "./seaport.ts";
import type { Secret } from "./secret.ts";

export interface OpenSeaOptions {
  apiKey: Secret;
  baseUrl: string;
  /** OpenSea's name for the chain. */
  chain: string;
  chainId: number;
  timeoutMs?: number;
  /** Wall clock in milliseconds, for the time to wait after too many requests. */
  now?: () => number;
}

export interface Listing {
  orderHash: Hex;
  /** What OpenSea says a buyer pays, in wei. */
  price: bigint;
}

export class OpenSeaError extends Error {
  /** True when asking for something else now would fail as well: no connection, a refused key, too many requests. */
  readonly stop: boolean;

  constructor(message: string, stop: boolean) {
    super(message);
    this.name = "OpenSeaError";
    this.stop = stop;
  }
}

/** How many of the cheapest listings are asked for. One in WETH or on another market may come first. */
const LISTINGS = 20;
const MAX_ANSWER_BYTES = 2_000_000;
/** How long to wait after "too many requests" when the answer does not say, and at most, in seconds. */
const WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 3_600;

export class OpenSea {
  private readonly options: OpenSeaOptions;
  private readonly slugs = new Map<Address, string>();
  private waitUntil = 0;

  constructor(options: OpenSeaOptions) {
    this.options = options;
  }

  /** The cheapest listings of a collection that are for ETH and on Seaport 1.6, cheapest first. */
  async cheapestListings(collection: Address): Promise<Listing[]> {
    const slug = await this.slugOf(collection);
    const answer = object(await this.call(`/api/v2/listings/collection/${slug}/best?limit=${LISTINGS}`), "answer");
    const listings: Listing[] = [];
    let unreadable: unknown = null;
    for (const entry of array(answer.listings, "listings")) {
      try {
        const listing = readListing(entry, collection, this.options.chain);
        if (listing !== null) listings.push(listing);
      } catch (error) {
        unreadable = error;
      }
    }
    // one odd entry is no reason to stop, but "nothing is listed" must not hide that nothing can be read
    if (listings.length === 0 && unreadable !== null) throw unreadable;
    return listings.sort((a, b) => (a.price === b.price ? 0 : a.price < b.price ? -1 : 1));
  }

  /** The signed order behind a listing, ready for `buyer` to send to Seaport. */
  async order(listing: Listing, buyer: Address): Promise<AdvancedOrder> {
    const { chain, chainId } = this.options;
    const answer = await this.call("/api/v2/listings/fulfillment_data", {
      listing: { hash: listing.orderHash, chain, protocol_address: SEAPORT },
      fulfiller: { address: buyer },
    });
    return readOrder(answer, chainId);
  }

  /** OpenSea's own name for a collection, which the search goes by. */
  private async slugOf(collection: Address): Promise<string> {
    const known = this.slugs.get(collection);
    if (known !== undefined) return known;
    const answer = object(await this.call(`/api/v2/chain/${this.options.chain}/contract/${collection}`), "answer");
    const slug = answer.collection;
    // it becomes part of the next address, so nothing in it may change where that leads
    if (typeof slug !== "string" || !/^[\w-]{1,200}$/.test(slug)) throw unusable("collection name");
    this.slugs.set(collection, slug);
    return slug;
  }

  private async call(path: string, body?: object): Promise<unknown> {
    const { baseUrl, apiKey, timeoutMs = 10_000, now = Date.now } = this.options;
    const wait = Math.ceil((this.waitUntil - now()) / 1000);
    if (wait > 0) throw new OpenSeaError(`OpenSea has had too many requests with this key; next try in ${wait}s`, true);
    let response: Response;
    let text: string;
    try {
      response = await fetch(baseUrl + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { accept: "application/json", "content-type": "application/json", "x-api-key": apiKey.reveal() },
        body: body === undefined ? null : JSON.stringify(body),
        // the key is for this address only, not for wherever it may point
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await readText(response);
    } catch (error) {
      const { message, cause } = error as { message?: string; cause?: { code?: string } };
      throw new OpenSeaError(`OpenSea did not answer: ${this.printable(cause?.code ?? message ?? "no reason given")}`, true);
    }
    if (!response.ok) {
      const { status } = response;
      if (status === 429) {
        const asked = Number(response.headers.get("retry-after") ?? WAIT_SECONDS);
        this.waitUntil = now() + Math.min(Number.isFinite(asked) && asked > 0 ? asked : WAIT_SECONDS, MAX_WAIT_SECONDS) * 1000;
      }
      const stop = status === 401 || status === 403 || status === 429 || status >= 500;
      throw new OpenSeaError(`OpenSea answered ${status}: ${this.printable(text)}`, stop);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw unusable("JSON");
    }
  }

  /** Text from outside, fit for a log: short, on one line, and without the key should it come back in it. */
  private printable(text: string): string {
    const clean = text.replaceAll(this.options.apiKey.reveal(), "(key)").replace(/[^\x20-\x7e]+/g, " ").trim();
    return clean.length > 200 ? `${clean.slice(0, 200)}...` : clean;
  }
}

async function readText(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of response.body ?? []) {
    bytes += part.byteLength;
    if (bytes > MAX_ANSWER_BYTES) throw new Error("the answer is too long");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

// ------------------------------------------------------------------ reading answers

const unusable = (what: string) => new OpenSeaError(`OpenSea's answer has no usable ${what}`, false);

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unusable(what);
  return value as Record<string, unknown>;
}

function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value) || value.length > 200) throw unusable(what);
  return value;
}

/** Amounts come as decimal text, small numbers as numbers, and a salt also in hex. */
function uint(value: unknown, what: string, bits = 256n): bigint {
  const isNumber = typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const isText = typeof value === "string" && /^(\d{1,78}|0x[0-9a-fA-F]{1,64})$/.test(value);
  if (!isNumber && !isText) throw unusable(what);
  const number = BigInt(value as number | string);
  if (number >= 1n << bits) throw unusable(what);
  return number;
}

function address(value: unknown, what: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw unusable(what);
  return getAddress(value);
}

function bytes(value: unknown, what: string, length?: number): Hex {
  if (!isHex(value) || value.length % 2 !== 0 || (length !== undefined && size(value) !== length)) throw unusable(what);
  return value;
}

/** A listing of this collection for ETH on Seaport 1.6. Null for any other. Throws if it cannot be read. */
export function readListing(entry: unknown, collection: Address, chain: string): Listing | null {
  const listing = object(entry, "listing");
  const price = object(object(listing.price, "price").current, "price");
  if (listing.chain !== chain || price.currency !== "ETH" || price.decimals !== 18) return null;
  if (!isAddressEqual(address(listing.protocol_address, "market"), SEAPORT)) return null;
  // the token is not always named here; the order says it in any case
  const { asset } = listing;
  if (asset !== undefined && asset !== null && !isAddressEqual(address(object(asset, "token").contract, "token"), collection)) return null;
  return { orderHash: bytes(listing.order_hash, "order hash", 32), price: uint(price.value, "price") };
}

/** The order in an answer to `fulfillment_data`. Throws unless all of it can be read. */
export function readOrder(answer: unknown, chainId: number): AdvancedOrder {
  const transaction = object(object(object(answer, "answer").fulfillment_data, "order").transaction, "order");
  if (!isAddressEqual(address(transaction.to, "market"), SEAPORT)) throw new OpenSeaError("the order is not for Seaport 1.6", false);
  if (transaction.chain !== chainId) throw new OpenSeaError("the order is for another chain", false);
  const input = object(transaction.input_data, "order");
  const order = readFull(input) ?? readBasic(input);
  if (order === null) {
    throw new OpenSeaError("the order is to be bought in a way the keeper does not know", false);
  }
  const asked = order.parameters.consideration.reduce((sum, item) => sum + item.startAmount, 0n);
  if (uint(transaction.value, "price") !== asked) throw new OpenSeaError("the price is not what the order asks for", false);
  return order;
}

/**
 * The arguments of Seaport's `fulfillAdvancedOrder`, less those the keeper fills in itself, or of its
 * `fulfillOrder`, which are the same order without an amount and extra data.
 */
function readFull(input: Record<string, unknown>): AdvancedOrder | null {
  if (input.advancedOrder === undefined && input.order === undefined) return null;
  const order = object(input.advancedOrder ?? { numerator: 1, denominator: 1, extraData: "0x", ...object(input.order, "order") }, "order");
  const p = object(order.parameters, "order");
  if (array(input.criteriaResolvers ?? [], "criteria").length > 0) throw new OpenSeaError("the order is for any of several tokens", false);
  return {
    parameters: {
      offerer: address(p.offerer, "seller"),
      zone: address(p.zone, "zone"),
      offer: array(p.offer, "offer").map((item) => readItem(item, "offer")),
      consideration: array(p.consideration, "consideration").map((item): ConsiderationItem => ({
        ...readItem(item, "consideration"),
        recipient: address(object(item, "consideration").recipient, "consideration"),
      })),
      orderType: Number(uint(p.orderType, "order type", 8n)),
      startTime: uint(p.startTime, "start"),
      endTime: uint(p.endTime, "end"),
      zoneHash: bytes(p.zoneHash, "zone hash", 32),
      salt: uint(p.salt, "salt"),
      conduitKey: bytes(p.conduitKey, "conduit key", 32),
      totalOriginalConsiderationItems: uint(p.totalOriginalConsiderationItems, "consideration"),
    },
    numerator: uint(order.numerator, "amount", 120n),
    denominator: uint(order.denominator, "amount", 120n),
    signature: bytes(order.signature, "signature"),
    extraData: bytes(order.extraData, "extra data"),
  };
}

function readItem(value: unknown, what: string): OfferItem {
  const item = object(value, what);
  return {
    itemType: Number(uint(item.itemType, what, 8n)),
    token: address(item.token, what),
    identifierOrCriteria: uint(item.identifierOrCriteria, what),
    startAmount: uint(item.startAmount, what),
    endAmount: uint(item.endAmount, what),
  };
}

/**
 * The arguments of Seaport's `fulfillBasicOrder`, a shorter way to write the most common orders. They are
 * turned into the full order, the one the seller signed, so that there is one way to buy and to check it.
 * Of the 24 basic order types only the first four sell an ERC-721 for ETH.
 */
function readBasic(input: Record<string, unknown>): AdvancedOrder | null {
  if (input.parameters === undefined) return null;
  const p = object(input.parameters, "order");
  const basicOrderType = Number(uint(p.basicOrderType, "order type", 8n));
  if (basicOrderType > 3) throw new OpenSeaError("the order does not sell an ERC-721 for ETH", false);
  const offerer = address(p.offerer, "seller");
  const amount = uint(p.offerAmount, "offer");
  const paid = (value: bigint, recipient: Address): ConsiderationItem => ({
    itemType: ITEM.native,
    token: zeroAddress,
    identifierOrCriteria: 0n,
    startAmount: value,
    endAmount: value,
    recipient,
  });
  return {
    parameters: {
      offerer,
      zone: address(p.zone, "zone"),
      offer: [
        {
          itemType: ITEM.erc721,
          token: address(p.offerToken, "offer"),
          identifierOrCriteria: uint(p.offerIdentifier, "offer"),
          startAmount: amount,
          endAmount: amount,
        },
      ],
      consideration: [
        paid(uint(p.considerationAmount, "consideration"), offerer),
        ...array(p.additionalRecipients, "consideration").map((entry) => {
          const extra = object(entry, "consideration");
          return paid(uint(extra.amount, "consideration"), address(extra.recipient, "consideration"));
        }),
      ],
      orderType: basicOrderType,
      startTime: uint(p.startTime, "start"),
      endTime: uint(p.endTime, "end"),
      zoneHash: bytes(p.zoneHash, "zone hash", 32),
      salt: uint(p.salt, "salt"),
      conduitKey: bytes(p.offererConduitKey, "conduit key", 32),
      totalOriginalConsiderationItems: uint(p.totalOriginalAdditionalRecipients, "consideration") + 1n,
    },
    numerator: 1n,
    denominator: 1n,
    signature: bytes(p.signature, "signature"),
    extraData: "0x",
  };
}
