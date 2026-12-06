import { describe, expect, it } from "vitest";
import { newParts } from "./strokes";

describe("drawing a diagram that is built up step by step", () => {
  it("draws nothing extra the first time it is seen, then only the parts it added", () => {
    expect(newParts(["a#1", "b#1"], undefined)).toEqual([]);
    expect(newParts(["a#1", "b#1", "c#1", "b#2"], new Set(["a#1", "b#1"]))).toEqual(["c#1", "b#2"]);
    expect(newParts(["a#1"], new Set(["a#1", "b#1"]))).toEqual([]);
  });
});
