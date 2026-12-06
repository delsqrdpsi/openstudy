import { describe, expect, it } from "vitest";
import { accessArgs, accessPrompt, tutorAccess } from "./access";

describe("tutor access", () => {
  it("defaults to full and reads web/none", () => {
    expect(tutorAccess(undefined)).toBe("full");
    expect(tutorAccess("nonsense")).toBe("full");
    expect(tutorAccess(" Web ")).toBe("web");
    expect(tutorAccess("none")).toBe("none");
  });

  it("maps each level to CLI flags", () => {
    expect(accessArgs("none")).toEqual(["--tools", ""]);
    expect(accessArgs("web")).toEqual(["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch", "--permission-mode", "dontAsk"]);
    expect(accessArgs("full")).toEqual(["--tools", "default", "--permission-mode", "bypassPermissions"]);
  });

  it("tells the tutor what it can reach", () => {
    expect(accessPrompt("none")).toBe("");
    expect(accessPrompt("web")).toMatch(/cannot run commands/);
    expect(accessPrompt("full")).toMatch(/clone and read GitHub repos/);
  });
});
