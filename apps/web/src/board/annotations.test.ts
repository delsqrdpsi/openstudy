import { describe, it, expect } from "vitest";
import { findMatch, foldText, hashId, seeded, wobblyEllipse, type Rect } from "./annotations";

describe("annotation matching", () => {
  it("finds exact text", () => {
    expect(findMatch("Red has the longest wavelength", "longest")).toEqual([12, 19]);
  });
  it("tolerates quotes, dashes, case and spacing", () => {
    const text = 'AlphaZero never saw human games — just a win/lose signal, a binary “did it succeed?” reward.';
    const r = findMatch(text, 'a binary "did it succeed?" reward');
    expect(r).not.toBeNull();
    expect(text.slice(r![0], r![1])).toBe('a binary “did it succeed?” reward');
    const r2 = findMatch(text, "Win/Lose  Signal");
    expect(text.slice(r2![0], r2![1])).toBe("win/lose signal");
    const r3 = findMatch("Tiny parts, tight clearances - a tilted nut jams", "tight clearances — a tilted nut");
    expect(r3).not.toBeNull();
  });
  it("returns null when the phrase is not there", () => {
    expect(findMatch("The policy keeps correcting", "reward signal")).toBeNull();
  });
  it("folds text with a map back to the original", () => {
    const { folded, map } = foldText("  Hello  “World” ");
    expect(folded).toBe('hello "world"');
    expect(map[0]).toBe(2);
  });
});

/** The points a loop passes through, read back from its path. */
function loopPoints(d: string): [number, number][] {
  const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
  return pts;
}
const reach = (pts: [number, number][], r: Rect) => Math.max(r.x - Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0])) - (r.x + r.w));
const inside = (pts: [number, number][], r: Rect) => pts.filter(([x, y]) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h).length;

describe("the circle mark", () => {
  // A word and a phrase as they measure on the board: one line of text, 34 px tall.
  const word: Rect = { x: 100, y: 100, w: 44, h: 34 };
  const phrase: Rect = { x: 100, y: 100, w: 215, h: 34 };

  it("around words stays inside the gap to the next word and never cuts through the text", () => {
    for (const seed of ["ann_ratio", "a", "ann_2", "circle_x"]) {
      for (const r of [word, phrase]) {
        const pts = loopPoints(wobblyEllipse(r, seeded(hashId(seed)), true).d);
        // The gap between two words on the board is about 6 px, and the pen is 3 px wide.
        expect(reach(pts, word === r ? word : phrase)).toBeLessThan(r === word ? 5 : 9);
        expect(inside(pts, r)).toBe(0);
      }
    }
  });
  it("around a picture region is still a round loop, wider than the region", () => {
    const region: Rect = { x: 50, y: 50, w: 120, h: 90 };
    const pts = loopPoints(wobblyEllipse(region, seeded(7)).d);
    expect(reach(pts, region)).toBeGreaterThan(25);
    expect(inside(pts, region)).toBe(0);
  });
  it("around a word used to run 12 px into its neighbour (the default, round shape)", () => {
    expect(reach(loopPoints(wobblyEllipse(word, seeded(hashId("ann_ratio"))).d), word)).toBeGreaterThan(10);
  });
});
