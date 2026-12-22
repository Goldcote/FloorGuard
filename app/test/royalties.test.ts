// What the floor check shows: the sums, the search, how numbers are written, and the data they come from.
import { describe, expect, it } from "vitest";
import { isAddress } from "viem";
import data from "../src/generated/royalties.json";
import {
  type RoyaltyCollection,
  byPaid,
  countText,
  ethText,
  findCollection,
  percentText,
  pledgeFromNumbers,
  pledgeOver,
  searchCollections,
  slugOf,
} from "../src/lib/royalties";

const WEEK = 7 * 86_400;
const collections = data.collections as RoyaltyCollection[];
const make = (over: Partial<RoyaltyCollection>): RoyaltyCollection => ({
  address: "0x00000000000000000000000000000000000000aa",
  name: "Example",
  sales: 10,
  volume: 10,
  paying: 1,
  supply: 1_000,
  works: "sell",
  royalties: [1, 0, 3],
  floors: [0.5, 0.5, 1],
  ...over,
});

describe("what a pledge would have been worth", () => {
  it("divides each week's royalties by that week's floor", () => {
    const sum = pledgeOver(make({}), 0.5, 10 * WEEK);
    expect(sum).toMatchObject({ royalties: 4, pledged: 2, nfts: 2.5, ofSupply: 0.0025 });
    expect(sum.weeks.map((w) => w.nfts)).toEqual([1, 0, 1.5]);
    // the weeks end with the period and touch each other
    expect(sum.weeks.map((w) => [w.from / WEEK, w.to / WEEK])).toEqual([[7, 8], [8, 9], [9, 10]]);
  });

  it("does not make up a number where there is no floor or no known supply", () => {
    const sum = pledgeOver(make({ floors: [0, 0.5, 1], supply: 0 }), 1, 10 * WEEK);
    expect(sum.nfts).toBe(3);
    expect(sum.ofSupply).toBeUndefined();
    expect(pledgeOver(make({}), 0, 10 * WEEK)).toMatchObject({ pledged: 0, nfts: 0 });
  });

  it("does the same for numbers somebody types", () => {
    // 100 ETH of sales, 5% royalty, paid on 40% of them, half of it pledged, a floor of 0.2 ETH
    const sum = pledgeFromNumbers({ monthlyVolume: 100, royaltyPercent: 5, payingPercent: 40, floor: 0.2 }, 0.5);
    expect(sum.pledged).toBeCloseTo(1, 12);
    expect(sum.nfts).toBeCloseTo(5, 12);
    expect(pledgeFromNumbers({ monthlyVolume: 100, royaltyPercent: 5, payingPercent: 40, floor: 0 }, 0.5).nfts).toBe(0);
  });
});

describe("who is paid", () => {
  it("puts every collection into one of three groups and adds each up", () => {
    const some = [
      make({ paying: 0.2, volume: 100 }),
      make({ paying: 0.201, works: "ask" }),
      make({ paying: 0.8 }),
      make({ paying: 0.801, volume: 10, works: "ask" }),
      make({ paying: 1, volume: 20, works: "send" }),
      make({ paying: 1, volume: 30, works: "locked" }),
    ];
    const { rarely, sometimes, mostly } = byPaid(some);
    expect([rarely, sometimes, mostly].map((g) => g.collections.length)).toEqual([1, 2, 3]);
    expect(rarely).toMatchObject({ volume: 100, paid: 4, gated: 0 });
    expect(sometimes.gated).toBe(1);
    // a project that stopped all transfers did not turn a marketplace away
    expect(mostly).toMatchObject({ volume: 60, paid: 12, gated: 2 });
  });

  // README.md, docs/, research/royalties/README.md and paper/src/content.mjs say these numbers in words
  it("finds in the data what the documents say about it", () => {
    const { rarely, sometimes, mostly } = byPaid(collections);
    expect([rarely, sometimes, mostly].map((g) => g.collections.length)).toEqual([36, 7, 78]);
    expect([rarely, mostly].map((g) => [Math.round(g.volume), Math.round(g.paid), g.gated])).toEqual([
      [15_366, 28, 0],
      [4_270, 230, 59],
    ]);
    const works = (...kinds: string[]) => collections.filter((c) => kinds.includes(c.works)).length;
    expect([works("sell"), works("send"), works("ask"), works("locked"), works("no", "")]).toEqual([58, 34, 27, 2, 0]);
    expect(data.boughtBack).toEqual({ collections: 28, tokens: 1307, eth: 55.9 });
  });
});

describe("finding a collection", () => {
  it("turns a name into a link and finds it again", () => {
    expect(slugOf("Sections by Grant Yun")).toBe("sections-by-grant-yun");
    expect(slugOf("  Café №5! ")).toBe("cafe-no5");
    for (const c of collections) {
      expect(findCollection(collections, slugOf(c.name))?.address, c.name).toBe(c.address);
      expect(findCollection(collections, c.address.toUpperCase().replace("0X", "0x"))?.name).toBe(c.name);
    }
    expect(findCollection(collections, undefined)).toBeUndefined();
    expect(findCollection(collections, "")).toBeUndefined();
    expect(findCollection(collections, "!!!")).toBeUndefined();
    expect(findCollection(collections, "no such collection")).toBeUndefined();
  });

  it("offers names that start with what was typed before names that contain it", () => {
    const some = [make({ name: "Mutant Apes" }), make({ name: "Ape Kids" }), make({ name: "Milady" })];
    expect(searchCollections(some, "ape").map((c) => c.name)).toEqual(["Ape Kids", "Mutant Apes"]);
    expect(searchCollections(some, "  ")).toEqual([]);
    expect(searchCollections(some, "a", 1)).toHaveLength(1);
    expect(searchCollections(some, some[0].address)).toHaveLength(3); // an address is matched as a whole
    expect(searchCollections(some, "0x00000000000000000000000000000000000000ab")).toEqual([]);
  });
});

describe("numbers for reading", () => {
  it("rounds without ever showing nothing where there is something", () => {
    expect([0, 0.04, 0.1, 1.24, 9.96, 10.4, 1_824.4].map(countText)).toEqual(["0", "less than 0.1", "0.1", "1.2", "10", "10", "1,824"]);
    expect([0, 0.0002, 0.1, 0.4567, 1, 15.034, 460.5, 39_718].map(ethText)).toEqual(["0", "less than 0.001", "0.1", "0.457", "1.00", "15.03", "461", "39,718"]);
    expect([0, 0.00005, 0.0042, 0.034, 0.5, 1].map(percentText)).toEqual(["0%", "under 0.01%", "0.42%", "3.4%", "50%", "100%"]);
  });
});

describe("the data", () => {
  const weeks = collections[0].royalties.length;

  it("covers whole weeks, and every row is complete", () => {
    expect(weeks).toBeGreaterThanOrEqual(12);
    expect((data.to - data.from) / WEEK).toBeGreaterThan(weeks - 1);
    expect((data.to - data.from) / WEEK).toBeLessThanOrEqual(weeks);
    expect(data.lastBlock).toBeGreaterThan(data.firstBlock);
    for (const c of collections) {
      expect(isAddress(c.address, { strict: false }), c.name).toBe(true);
      expect(c.name.trim(), c.address).not.toBe("");
      expect(["sell", "send", "ask", "locked", "no", ""], c.name).toContain(c.works);
      expect(c.royalties, c.name).toHaveLength(weeks);
      expect(c.floors, c.name).toHaveLength(weeks);
      expect(c.paying, c.name).toBeGreaterThan(0);
      expect(c.paying, c.name).toBeLessThanOrEqual(1);
      expect(c.sales, c.name).toBeGreaterThan(0);
      c.royalties.forEach((eth, i) => {
        expect(eth, c.name).toBeGreaterThanOrEqual(0);
        // a week without a floor would silently drop that week's royalties
        if (eth > 0) expect(c.floors[i], `${c.name}, week ${i}`).toBeGreaterThan(0);
      });
    }
  });

  it("names no collection twice, not even in a link", () => {
    expect(new Set(collections.map((c) => c.address.toLowerCase())).size).toBe(collections.length);
    expect(new Set(collections.map((c) => slugOf(c.name))).size).toBe(collections.length);
    for (const c of collections) expect(slugOf(c.name), c.name).toMatch(/^[a-z0-9-]+$/);
  });

  it("adds up to no more than the whole market it was taken from", () => {
    const total = (pick: (c: RoyaltyCollection) => number) => collections.reduce((sum, c) => sum + pick(c), 0);
    expect(total((c) => c.sales)).toBeLessThanOrEqual(data.sales);
    expect(total((c) => c.volume)).toBeLessThanOrEqual(data.volumeEth);
    expect(total((c) => c.royalties.reduce((a, b) => a + b, 0))).toBeLessThanOrEqual(data.creatorEth);
    expect(data.boughtBack.collections).toBeGreaterThan(0);
    expect(data.boughtBack.collections).toBeLessThanOrEqual(collections.length);
    expect(data.boughtBack.tokens).toBeLessThanOrEqual(total((c) => c.sales));
    expect(data.boughtBack.eth).toBeLessThanOrEqual(total((c) => c.volume));
  });
});
