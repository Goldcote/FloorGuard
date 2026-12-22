// Circles packed close together, for a chart in which the size of a circle is an amount and its place
// only says which group it belongs to. Pure and the same on every run; the app and the pictures of
// shared links (scripts/share.ts) draw from it.
import type { PaidGroup, RoyaltyCollection } from "../lib/royalties.ts";

export type Circle = { x: number; y: number; r: number };
export type Cluster = { circles: Circle[]; width: number; height: number };

/**
 * Places circles `gap` apart, the largest first, each next one where it touches two others as near as it
 * fits to the middle of all that are there already (their centre of mass). The result has the order of
 * the input and starts at (0, 0).
 */
export function packCircles(radii: readonly number[], gap: number): Cluster {
  const order = radii.map((r, index) => ({ r: r + gap / 2, index })).sort((a, b) => b.r - a.r || a.index - b.index);
  const placed: (Circle & { index: number })[] = [];
  const middle = { x: 0, y: 0, mass: 0 };
  for (const { r, index } of order) {
    let best = { x: 0, y: 0 };
    if (placed.length === 1) best = { x: placed[0].r + r, y: 0 };
    if (placed.length > 1) {
      let nearest = Infinity;
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          for (const at of touching(placed[i], placed[j], r)) {
            const distance = Math.hypot(at.x - middle.x, at.y - middle.y);
            if (distance >= nearest || placed.some((other) => Math.hypot(other.x - at.x, other.y - at.y) < other.r + r - 1e-6)) continue;
            nearest = distance;
            best = at;
          }
        }
      }
    }
    placed.push({ ...best, r, index });
    const mass = middle.mass + r ** 2;
    middle.x += ((best.x - middle.x) * r ** 2) / mass;
    middle.y += ((best.y - middle.y) * r ** 2) / mass;
    middle.mass = mass;
  }
  const left = Math.min(...placed.map((c) => c.x - c.r), Infinity);
  const top = Math.min(...placed.map((c) => c.y - c.r), Infinity);
  const circles: Circle[] = new Array(radii.length);
  for (const c of placed) circles[c.index] = { x: c.x - left, y: c.y - top, r: c.r - gap / 2 };
  return {
    circles,
    width: placed.length === 0 ? 0 : Math.max(...placed.map((c) => c.x + c.r)) - left,
    height: placed.length === 0 ? 0 : Math.max(...placed.map((c) => c.y + c.r)) - top,
  };
}

/** The two places where a circle of radius `r` touches both `a` and `b`, if it can. */
function touching(a: Circle, b: Circle, r: number): { x: number; y: number }[] {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const apart = Math.hypot(dx, dy);
  const [toA, toB] = [a.r + r, b.r + r];
  if (apart > toA + toB || apart < 1e-9) return [];
  const along = (toA ** 2 - toB ** 2 + apart ** 2) / (2 * apart);
  const aside = Math.sqrt(Math.max(0, toA ** 2 - along ** 2));
  const [x, y] = [a.x + (dx * along) / apart, a.y + (dy * along) / apart];
  return [
    { x: x + (dy * aside) / apart, y: y - (dx * aside) / apart },
    { x: x - (dy * aside) / apart, y: y + (dx * aside) / apart },
  ];
}

/** A collection's circle has the area of what was traded. In this unit one ETH is one square, so nothing is in pixels yet. */
const radiusOf = (collection: RoyaltyCollection) => Math.sqrt(collection.volume / Math.PI);
/** Small enough to close up, large enough to see between two circles at any size the chart is drawn. */
const GAP = 1.1;

export const packCollections = (collections: readonly RoyaltyCollection[]): Cluster => packCircles(collections.map(radiusOf), GAP);

export type Label = { lines: string[]; size: number };

/**
 * A name broken into lines that stay inside a circle of `r` pixels, as large as fits between `least` and
 * `most`; nothing if it does not fit. `wide` is the width of an average letter, in letter heights.
 */
export function labelIn(name: string, r: number, { least = 10, most = 17, wide = 0.57 } = {}): Label | undefined {
  const words = name.split(" ");
  for (let size = most; size >= least; size -= 0.5) {
    for (let count = 1; count <= Math.min(words.length, 4); count++) {
      const lines = breakWords(words, count);
      const high = size * 1.12;
      const fits = lines.every((line, i) => {
        // the corner of the line that is farthest from the middle
        const far = Math.abs((i - (count - 1) / 2) * high) + size * 0.42;
        return far < r && line.length * size * wide <= 2 * Math.sqrt(r ** 2 - far ** 2) - 6;
      });
      if (fits) return { lines, size };
    }
  }
  return undefined;
}

/** Words in `count` lines, so that the longest line is as short as it can be. */
function breakWords(words: readonly string[], count: number): string[] {
  if (count === 1) return [words.join(" ")];
  let best: string[] = [];
  let shortest = Infinity;
  for (let first = 1; first <= words.length - count + 1; first++) {
    const lines = [words.slice(0, first).join(" "), ...breakWords(words.slice(first), count - 1)];
    const longest = Math.max(...lines.map((line) => line.length));
    if (longest < shortest) [shortest, best] = [longest, lines];
  }
  return best;
}

/** From left to right, as the chart shows them. */
export const PAID_GROUPS: readonly PaidGroup[] = ["rarely", "sometimes", "mostly"];
