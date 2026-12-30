import { describe, expect, it } from "vitest";
import { checkRange, formatTime, parseTime } from "./timeText";

describe("parseTime", () => {
  it("reads plain seconds and clock forms", () => {
    expect(parseTime("75")).toBe(75);
    expect(parseTime("1:15")).toBe(75);
    expect(parseTime("01:15")).toBe(75);
    expect(parseTime("1:02:03")).toBe(3723);
    expect(parseTime(" 1:15.5 ")).toBe(75.5);
  });
  it("refuses what is not a time", () => {
    for (const s of ["", "a", "1:75", "1:2:3:4", "-5", "1::2", "1:60", "1.5:10", "  "]) expect(parseTime(s)).toBeNull();
  });
});

describe("formatTime", () => {
  it("formats short and long", () => {
    expect(formatTime(75)).toBe("1:15");
    expect(formatTime(5)).toBe("0:05");
    expect(formatTime(3723)).toBe("1:02:03");
    expect(formatTime(3600)).toBe("1:00:00");
  });
});

describe("checkRange", () => {
  it("checks a row", () => {
    expect(checkRange({ start: "", end: "" }, 600)).toEqual({ kind: "empty" });
    expect(checkRange({ start: "", end: "1:00" }, 600)).toEqual({ kind: "ok", start: 0, end: 60 });
    expect(checkRange({ start: "1:00", end: "" }, 600)).toEqual({ kind: "ok", start: 60, end: null });
    expect(checkRange({ start: "x", end: "" }, 600)).toEqual({ kind: "bad", reason: "start" });
    expect(checkRange({ start: "1:00", end: "y" }, 600)).toEqual({ kind: "bad", reason: "end" });
    expect(checkRange({ start: "2:00", end: "1:00" }, 600)).toEqual({ kind: "bad", reason: "order" });
    expect(checkRange({ start: "1:00", end: "1:00" }, 600)).toEqual({ kind: "bad", reason: "order" });
    expect(checkRange({ start: "1:00", end: "11:00" }, 600)).toEqual({ kind: "bad", reason: "beyond" });
    expect(checkRange({ start: "10:00", end: "" }, 600)).toEqual({ kind: "bad", reason: "beyond" });
    expect(checkRange({ start: "1:00", end: "99:00" }, null)).toEqual({ kind: "ok", start: 60, end: 5940 });
  });
});
