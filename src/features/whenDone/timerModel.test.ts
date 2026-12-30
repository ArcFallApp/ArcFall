import { describe, expect, it } from "vitest";
import { atTime, formatDuration, formatReadout, parseMinutes, readout, trTimeSuffix } from "./timerModel";

describe("timerModel", () => {
  it("readout: clock from an hour, minutes rounded up, seconds while counting", () => {
    const now = 0;
    expect(readout({ deadlineMs: 119 * 60_000 + 1, remaining: null }, now)).toEqual({ kind: "clock", text: "2:00" });
    expect(readout({ deadlineMs: 60 * 60_000, remaining: null }, now)).toEqual({ kind: "clock", text: "1:00" });
    expect(readout({ deadlineMs: 59 * 60_000, remaining: null }, now)).toEqual({ kind: "minutes", value: 59 });
    expect(readout({ deadlineMs: 44 * 60_000 + 1_000, remaining: null }, now)).toEqual({ kind: "minutes", value: 45 });
    expect(readout({ deadlineMs: 1440 * 60_000, remaining: null }, now)).toEqual({ kind: "clock", text: "24:00" });
    expect(readout({ deadlineMs: 30_000, remaining: 38 }, now)).toEqual({ kind: "seconds", value: 38 });
    expect(readout({ deadlineMs: null, remaining: 38 }, now)).toEqual({ kind: "seconds", value: 38 }); // queue mode
    // The countdown's first second: "1 dk" -> "59 sn", never "60 sn".
    expect(readout({ deadlineMs: 60_000, remaining: 60 }, now)).toEqual({ kind: "minutes", value: 1 });
    expect(readout({ deadlineMs: 59_000, remaining: 59 }, now)).toEqual({ kind: "seconds", value: 59 });
    expect(readout({ deadlineMs: null, remaining: null }, now)).toBeNull();
    expect(readout({ deadlineMs: 30_000, remaining: 0 }, now)).toBeNull();
    expect(readout({ deadlineMs: 0, remaining: null }, 5_000)).toEqual({ kind: "minutes", value: 1 }); // never below 1
  });

  it("formatReadout adds the unit, a clock stays bare", () => {
    const t = (k: string) => ({ "timer.unit.min": "dk", "timer.unit.sec": "sn" })[k] ?? k;
    expect(formatReadout({ kind: "minutes", value: 45 }, t)).toBe("45 dk");
    expect(formatReadout({ kind: "seconds", value: 38 }, t)).toBe("38 sn");
    expect(formatReadout({ kind: "clock", text: "1:59" }, t)).toBe("1:59");
  });

  it("parseMinutes takes whole minutes 1..1440 only", () => {
    expect(parseMinutes(" 45 ")).toBe(45);
    expect(parseMinutes("1440")).toBe(1440);
    for (const bad of ["", "0", "1441", "4.5", "-3", "abc", "1e2"]) expect(parseMinutes(bad)).toBeNull();
  });

  it("trTimeSuffix follows the last spoken number", () => {
    const cases = [[21, 32], [21, 30], [21, 40], [21, 50], [21, 0], [10, 0], [13, 3], [9, 6], [0, 0]];
    expect(cases.map(([h, m]) => trTimeSuffix(h, m))).toEqual(["de", "da", "ta", "de", "de", "da", "te", "da", "da"]);
  });

  it("formatDuration", () => {
    const t = (k: string) => ({ "timer.unit.min": "dk", "timer.unit.hour": "sa" })[k] ?? k;
    expect([45, 60, 119, 120].map(m => formatDuration(m, t))).toEqual(["45 dk", "1 sa", "1 sa 59 dk", "2 sa"]);
  });

  it("atTime: Turkish with its suffix, English with 'at'", () => {
    const at = new Date(2026, 11, 27, 21, 32).getTime();
    const tr = (k: string) => (k === "common.dateLocale" ? "tr-TR" : k);
    const en = (k: string) => (k === "common.dateLocale" ? "en-US" : k);
    expect(atTime(at, "turkish", tr)).toBe("21:32'de");
    expect(atTime(new Date(2026, 11, 27, 9, 5).getTime(), "turkish", tr)).toBe("09:05'te");
    expect(atTime(at, "english", en)).toBe("at 9:32 PM");
  });
});
