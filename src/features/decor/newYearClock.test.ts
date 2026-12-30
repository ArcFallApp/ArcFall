import { describe, expect, it } from "vitest";
import { newYearClock, newYearMidnight } from "./newYearClock";

const M = new Date(2027, 0, 1).getTime();

describe("newYearClock", () => {
  it("waits until ten seconds before midnight", () => {
    expect(newYearClock(M - 10001, M)).toEqual({ phase: "before", inMs: 1 });
  });
  it("counts the last ten seconds, each number until its second ends", () => {
    expect(newYearClock(M - 10000, M)).toEqual({ phase: "countdown", n: 10, nextMs: 1000 });
    expect(newYearClock(M - 9999, M)).toEqual({ phase: "countdown", n: 10, nextMs: 999 });
    expect(newYearClock(M - 1, M)).toEqual({ phase: "countdown", n: 1, nextMs: 1 });
  });
  it("midnight lasts five seconds, then it is after", () => {
    expect(newYearClock(M, M)).toEqual({ phase: "midnight" });
    expect(newYearClock(M + 4999, M)).toEqual({ phase: "midnight" });
    expect(newYearClock(M + 5000, M)).toEqual({ phase: "after" });
  });
});

describe("newYearMidnight", () => {
  it("31 December: the coming midnight; 1 January: the one just passed; other days: none", () => {
    expect(newYearMidnight(new Date(2026, 11, 31, 12))).toBe(M);
    expect(newYearMidnight(new Date(2027, 0, 1, 0, 0, 3))).toBe(M);
    expect(newYearMidnight(new Date(2026, 11, 30, 12))).toBeNull();
  });
});
