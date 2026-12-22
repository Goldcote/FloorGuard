// What creators were paid on real sales, and what a pledged share of it would have bought. The data
// comes from research/royalties (its README says what is counted and what is not); the sums here are
// pure and tested in test/royalties.test.ts.
import { isAddress, type Address } from "viem";

/**
 * How a collection's token behaves with the protocol, tried with the real contract on a copy of Ethereum.
 * "sell": owners can approve the bid or send to it. "send": only sending works, which is all the bid needs.
 * "ask": the project has to add the protocol's two addresses to its list of allowed operators first.
 * "locked": no holder can move a token at the moment. "no": tokens move, but not to the bid. "": not tried.
 */
export type Works = "sell" | "send" | "ask" | "locked" | "no" | "";

export type RoyaltyCollection = {
  address: Address;
  name: string;
  sales: number;
  /** ETH, over the whole period. */
  volume: number;
  /** The part of the sales in which the creator was paid anything, 0 to 1. */
  paying: number;
  /** Tokens in existence; 0 if the contract does not say. */
  supply: number;
  works: Works;
  /** ETH paid to the creators, week by week. */
  royalties: number[];
  /** The collection's floor in ETH, week by week. */
  floors: number[];
};

export type RoyaltyData = {
  /** Unix seconds. */
  from: number;
  to: number;
  firstBlock: number;
  lastBlock: number;
  sales: number;
  volumeEth: number;
  creatorEth: number;
  /** What the listed projects bought back of their own collections, by hand. */
  boughtBack: { collections: number; tokens: number; eth: number };
  collections: RoyaltyCollection[];
};

/** The data is a chunk of its own, loaded when a page that shows it opens. */
export const loadRoyalties = async (): Promise<RoyaltyData> => (await import("../generated/royalties.json")).default as RoyaltyData;

export type PledgeWeek = { from: number; to: number; royalties: number; pledged: number; floor: number; nfts: number };
export type PledgeSum = {
  /** ETH the creators were paid. */
  royalties: number;
  /** The pledged part of it. */
  pledged: number;
  /** That part, week by week, in floor tokens at that week's floor. */
  nfts: number;
  /** `nfts` as a share of the supply, 0 to 1, when the supply is known. */
  ofSupply?: number;
  weeks: PledgeWeek[];
};

const WEEK = 7 * 86_400;

/** What pledging `share` (0 to 1) of the creators' earnings would have been worth over the period. */
export function pledgeOver(collection: Pick<RoyaltyCollection, "royalties" | "floors" | "supply">, share: number, to: number): PledgeSum {
  const count = collection.royalties.length;
  const weeks = collection.royalties.map((royalties, i): PledgeWeek => {
    const floor = collection.floors[i];
    const pledged = royalties * share;
    const end = to - (count - 1 - i) * WEEK;
    return { from: end - WEEK, to: end, royalties, pledged, floor, nfts: floor > 0 ? pledged / floor : 0 };
  });
  const sum = (pick: (week: PledgeWeek) => number) => weeks.reduce((total, week) => total + pick(week), 0);
  const nfts = sum((w) => w.nfts);
  return { royalties: sum((w) => w.royalties), pledged: sum((w) => w.pledged), nfts, ofSupply: collection.supply > 0 ? nfts / collection.supply : undefined, weeks };
}

/** The same sum for someone who types their own numbers: a month of sales at one floor. */
export function pledgeFromNumbers(input: { monthlyVolume: number; royaltyPercent: number; payingPercent: number; floor: number }, share: number): { pledged: number; nfts: number } {
  const pledged = input.monthlyVolume * (input.royaltyPercent / 100) * (input.payingPercent / 100) * share;
  return { pledged, nfts: input.floor > 0 ? pledged / input.floor : 0 };
}

/** ETH paid to a collection's creators over the whole period. */
export const paidToCreators = (collection: Pick<RoyaltyCollection, "royalties">): number => collection.royalties.reduce((sum, week) => sum + week, 0);

/** How often a collection's sales pay its creators: on a fifth of them or fewer, on more than four fifths, or in between. */
export type PaidGroup = "rarely" | "sometimes" | "mostly";
export const paidGroup = (collection: Pick<RoyaltyCollection, "paying">): PaidGroup => (collection.paying > 0.8 ? "mostly" : collection.paying <= 0.2 ? "rarely" : "sometimes");

/** Whether the contract turned one away that its project had not let in, when it was tried (see `Works`). */
export const isGated = (collection: Pick<RoyaltyCollection, "works">): boolean => collection.works === "send" || collection.works === "ask" || collection.works === "no";

export type PaidSum = { collections: RoyaltyCollection[]; volume: number; paid: number; gated: number };

/** The three groups, each with what was traded, what its creators were paid and how many of its contracts are gated. */
export function byPaid(collections: readonly RoyaltyCollection[]): Record<PaidGroup, PaidSum> {
  const groups: Record<PaidGroup, PaidSum> = { rarely: { collections: [], volume: 0, paid: 0, gated: 0 }, sometimes: { collections: [], volume: 0, paid: 0, gated: 0 }, mostly: { collections: [], volume: 0, paid: 0, gated: 0 } };
  for (const collection of collections) {
    const group = groups[paidGroup(collection)];
    group.collections.push(collection);
    group.volume += collection.volume;
    group.paid += paidToCreators(collection);
    group.gated += isGated(collection) ? 1 : 0;
  }
  return groups;
}

/** A name for links: lower case, words joined by hyphens. */
export const slugOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** By slug, address or exact name. */
export function findCollection(collections: readonly RoyaltyCollection[], key: string | undefined): RoyaltyCollection | undefined {
  if (!key) return undefined;
  const wanted = key.trim().toLowerCase();
  return collections.find((c) => c.address.toLowerCase() === wanted) ?? collections.find((c) => slugOf(c.name) === slugOf(wanted) && slugOf(wanted) !== "");
}

/** What a search box offers for what was typed: names that start with it first, then names that contain it. */
export function searchCollections(collections: readonly RoyaltyCollection[], text: string, limit = 8): RoyaltyCollection[] {
  const wanted = text.trim().toLowerCase();
  if (wanted === "") return [];
  if (isAddress(wanted, { strict: false })) return collections.filter((c) => c.address.toLowerCase() === wanted);
  const named = collections.map((c) => ({ c, at: c.name.toLowerCase().indexOf(wanted) })).filter(({ at }) => at >= 0);
  return named
    .sort((a, b) => Number(b.at === 0) - Number(a.at === 0))
    .slice(0, limit)
    .map(({ c }) => c);
}

/** A count of tokens: whole from ten up, one decimal below, and never a flat zero for something. */
export function countText(n: number): string {
  if (n >= 10) return Math.round(n).toLocaleString("en-US");
  if (n >= 0.1) return (Math.round(n * 10) / 10).toString();
  return n > 0 ? "less than 0.1" : "0";
}

/** ETH for reading: two decimals, three below one, and never a flat zero for something. */
export function ethText(n: number): string {
  if (n >= 100) return Math.round(n).toLocaleString("en-US");
  if (n >= 1) return n.toFixed(2);
  if (n > 0 && n < 0.0005) return "less than 0.001";
  return n.toFixed(3).replace(/\.?0+$/, "");
}

/** A share of a whole for reading. */
export const percentText = (part: number): string => {
  const percent = part * 100;
  if (percent > 0 && percent < 0.01) return "under 0.01%";
  return `${percent >= 10 ? Math.round(percent) : percent >= 1 ? percent.toFixed(1).replace(/\.0$/, "") : percent > 0 ? percent.toFixed(2) : 0}%`;
};
