// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { OPENING_SEEN_KEY, markOpeningSeen, openingDue, readOpeningSeen } from "./openingRule";

const base = {
  opening: "oct29" as const,
  motion: true,
  dateKey: "2026-10-29",
  seen: null,
  heroShown: true,
  focused: true,
  whatsNewOpen: false
};

describe("openingDue", () => {
  it("plays when everything allows it", () => {
    expect(openingDue(base)).toBe("play");
  });
  it.each([
    ["no opening today", { opening: null }],
    ["reduce motion", { motion: false }],
    ["already seen today", { seen: "2026-10-29" }],
    ["Türük not on screen", { heroShown: false }]
  ])("never: %s", (_n, patch) => {
    expect(openingDue({ ...base, ...patch })).toBe("never");
  });
  it("seen on another day does not count", () => {
    expect(openingDue({ ...base, seen: "2025-10-29" })).toBe("play");
  });
  it.each([
    ["window not focused", { focused: false }],
    ["What's New open", { whatsNewOpen: true }]
  ])("waits: %s", (_n, patch) => {
    expect(openingDue({ ...base, ...patch })).toBe("wait");
  });
});

describe("seen marker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });
  it("round-trips the day", () => {
    expect(markOpeningSeen("2026-04-23")).toBe(true);
    expect(readOpeningSeen()).toBe("2026-04-23");
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBe("2026-04-23");
  });
  it("reports failure when storage throws", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(markOpeningSeen("2026-04-23")).toBe(false);
  });
});
