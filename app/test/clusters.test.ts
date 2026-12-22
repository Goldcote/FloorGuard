// The packed circles of the royalty report.
import { describe, expect, it } from "vitest";
import data from "../src/generated/royalties.json";
import { byPaid, type RoyaltyCollection } from "../src/lib/royalties";
import { labelIn, packCircles, packCollections, PAID_GROUPS } from "../src/viz/clusters";

const collections = data.collections as RoyaltyCollection[];

describe("packed circles", () => {
  it("never lets two overlap, keeps the order it was given and stays inside its box", () => {
    for (const radii of [[], [5], [3, 4], [1, 9, 2, 2, 7, 1, 1, 5, 3], ...PAID_GROUPS.map((group) => byPaid(collections)[group].collections.map((c) => Math.sqrt(c.volume)))]) {
      const { circles, width, height } = packCircles(radii, 1);
      expect(circles.map((c) => c.r)).toEqual(radii.map((r) => expect.closeTo(r, 9)));
      circles.forEach((a, i) => {
        expect(a.x - a.r).toBeGreaterThanOrEqual(0);
        expect(a.y - a.r).toBeGreaterThanOrEqual(0);
        expect(a.x + a.r).toBeLessThanOrEqual(width);
        expect(a.y + a.r).toBeLessThanOrEqual(height);
        for (const b of circles.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r + 1 - 1e-5);
      });
    }
  });

  it("packs them close: at least two thirds of the box's ellipse is filled", () => {
    const { collections: rarely } = byPaid(collections).rarely;
    const { circles, width, height } = packCollections(rarely);
    const filled = circles.reduce((sum, c) => sum + c.r ** 2, 0) / ((width / 2) * (height / 2));
    expect(filled).toBeGreaterThan(0.66);
  });

  it("gives a circle the area of what was traded", () => {
    const { circles } = packCollections(collections);
    circles.forEach((c, i) => expect(Math.PI * c.r ** 2).toBeCloseTo(collections[i].volume, 6));
  });
});

describe("a name inside its circle", () => {
  it("breaks into lines, shrinks, and gives up when there is no room", () => {
    expect(labelIn("Bored Ape Yacht Club", 110)).toEqual({ lines: ["Bored Ape Yacht Club"], size: 17 });
    expect(labelIn("Bored Ape Yacht Club", 60)?.lines.length).toBeGreaterThan(1);
    expect(labelIn("Koda", 30)?.lines).toEqual(["Koda"]);
    expect(labelIn("Koda", 8)).toBeUndefined();
    expect(labelIn("Mutant Ape Yacht Club", 40)?.lines.join(" ")).toBe("Mutant Ape Yacht Club");
  });
});
