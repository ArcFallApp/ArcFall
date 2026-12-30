import { describe, expect, it } from "vitest";
import { standstillState } from "./standstill";

const at = (h: number, m: number, s = 0, ms = 0) => new Date(2026, 10, 10, h, m, s, ms);

describe("standstillState", () => {
  it("counts down to 09.05", () => {
    expect(standstillState(at(9, 4, 59))).toEqual({ phase: "before", inMs: 1000 });
    expect(standstillState(at(0, 10))).toEqual({ phase: "before", inMs: (8 * 60 + 55) * 60_000 });
  });
  it("lasts the minute from 09.05:00 to 09.06:00", () => {
    expect(standstillState(at(9, 5, 0))).toEqual({ phase: "during", leftMs: 60_000 });
    expect(standstillState(at(9, 5, 40))).toEqual({ phase: "during", leftMs: 20_000 });
    expect(standstillState(at(9, 5, 59, 999))).toEqual({ phase: "during", leftMs: 1 });
  });
  it("is over from 09.06", () => {
    expect(standstillState(at(9, 6, 0))).toEqual({ phase: "after" });
    expect(standstillState(at(23, 0))).toEqual({ phase: "after" });
  });
});
