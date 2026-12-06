import { describe, it, expect } from "vitest";
import { enclosingPart, findMatch, foldText } from "./annotations";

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

describe("a mark on a diagram part", () => {
  // The actor/critic diagram: two boxes, a label in each, and a frame round everything.
  const actorBox = { x: 130, y: 40, w: 80, h: 40 };
  const criticBox = { x: 130, y: 120, w: 80, h: 40 };
  const frame = { x: 0, y: 0, w: 300, h: 200 };
  const actor = { x: 150, y: 52, w: 36, h: 14 };

  it("circles the box the label sits in, not the whole drawing", () => {
    expect(enclosingPart(actor, [frame, criticBox, actorBox])).toEqual(actorBox);
  });
  it("circles the label alone when it sits in no shape, or only half in one", () => {
    const loose = { x: 230, y: 52, w: 60, h: 14 };
    expect(enclosingPart(loose, [actorBox, criticBox])).toBeNull();
    const edge = { x: 190, y: 52, w: 40, h: 14 }; // centre inside the actor box, most of it outside
    expect(enclosingPart(edge, [actorBox])).toBeNull();
  });
});
