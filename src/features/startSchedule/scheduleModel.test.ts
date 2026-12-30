import { describe, expect, it } from "vitest";
import { translations, type Language } from "../../i18n/translations";
import {
  ALL_DAYS,
  DEFAULT_SCHEDULE,
  dayBit,
  daysPhrase,
  hm,
  holdOf,
  holdText,
  parseHm,
  startSentence,
  stripSegments
} from "./scheduleModel";
import type { GateView } from "../../lib/ipc/types";

const tOf = (lang: Language) => (key: string) => translations[lang][key] ?? key;
const tr = tOf("turkish");
const en = tOf("english");

// 2026-12-28 is a Monday; local times, so the tests do not depend on the time zone.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();

const open: GateView = { open: true, opensAtMs: null, startNow: [], schedulePaused: [] };
const closed = (opensAtMs: number | null, over: Partial<GateView> = {}): GateView => ({
  open: false,
  opensAtMs,
  startNow: [],
  schedulePaused: [],
  ...over
});

describe("hm / parseHm", () => {
  it("formats minutes as HH:MM", () => {
    expect(hm(0)).toBe("00:00");
    expect(hm(60)).toBe("01:00");
    expect(hm(1439)).toBe("23:59");
  });

  it("reads typed times and refuses the rest", () => {
    expect(parseHm("1:5")).toBe(65);
    expect(parseHm("01:00")).toBe(60);
    expect(parseHm(" 23:59 ")).toBe(1439);
    expect(parseHm("0:00")).toBe(0);
    expect(parseHm("24:00")).toBeNull();
    expect(parseHm("12:60")).toBeNull();
    expect(parseHm("ab")).toBeNull();
    expect(parseHm("")).toBeNull();
  });
});

describe("days", () => {
  it("Monday is bit 0, Sunday bit 6", () => {
    expect(dayBit(new Date(2026, 11, 28))).toBe(1);
    expect(dayBit(new Date(2027, 0, 3))).toBe(1 << 6);
  });

  it("names the common sets and lists the others", () => {
    expect(daysPhrase(ALL_DAYS, tr)).toBe("Her gün");
    expect(daysPhrase(0b001_1111, tr)).toBe("Hafta içi");
    expect(daysPhrase(0b110_0000, tr)).toBe("Hafta sonu");
    expect(daysPhrase(0b001_0101, tr)).toBe("Pt, Ça, Cu");
    expect(daysPhrase(ALL_DAYS, en)).toBe("Every day");
    expect(daysPhrase(0b001_1111, en)).toBe("Weekdays");
    expect(daysPhrase(0b110_0000, en)).toBe("Weekends");
    expect(daysPhrase(0b001_0101, en)).toBe("Mo, We, Fr");
  });

  it("defaults match the spec", () => {
    expect(DEFAULT_SCHEDULE).toEqual({
      mode: "now",
      onceMin: 120,
      onceAt: null,
      startMin: 60,
      endMin: 420,
      days: ALL_DAYS,
      pauseAtEnd: true,
      trayHintShown: false
    });
  });
});

describe("holdOf", () => {
  it("is nothing while the gate is open", () => {
    expect(holdOf({ id: "a", status: "queued" }, open)).toBeNull();
  });

  it("a queued job waits behind a closed gate", () => {
    expect(holdOf({ id: "a", status: "queued" }, closed(5))).toEqual({ kind: "wait", atMs: 5 });
  });

  it("a start-now job does not wait", () => {
    expect(holdOf({ id: "a", status: "queued" }, closed(5, { startNow: ["a"] }))).toBeNull();
  });

  it("a job the schedule paused is paused until the gate opens", () => {
    expect(holdOf({ id: "a", status: "paused", paused: true }, closed(5, { schedulePaused: ["a"] }))).toEqual({ kind: "paused", atMs: 5 });
  });

  it("a job the user paused is not the schedule's", () => {
    expect(holdOf({ id: "a", status: "paused", paused: true }, closed(5))).toBeNull();
  });

  it("a running job does not wait", () => {
    expect(holdOf({ id: "a", status: "downloading" }, closed(5))).toBeNull();
  });
});

describe("holdText", () => {
  const now = at(28, 18, 40);

  it("today: only the time", () => {
    expect(holdText({ kind: "wait", atMs: at(28, 23, 0) }, now, "turkish", tr)).toBe("Bekliyor · 23:00'te başlar");
    expect(holdText({ kind: "wait", atMs: at(28, 23, 0) }, now, "english", en)).toBe("Waiting · starts at 23:00");
  });

  it("tomorrow: says tomorrow", () => {
    expect(holdText({ kind: "wait", atMs: at(29, 1, 0) }, now, "turkish", tr)).toBe("Bekliyor · yarın 01:00'de başlar");
    expect(holdText({ kind: "paused", atMs: at(29, 1, 30) }, now, "turkish", tr)).toBe("Duraklatıldı · yarın 01:30'da devam");
    expect(holdText({ kind: "wait", atMs: at(29, 1, 0) }, now, "english", en)).toBe("Waiting · starts tomorrow at 01:00");
  });

  it("a later day: the day's full name", () => {
    expect(holdText({ kind: "wait", atMs: at(30, 1, 0) }, now, "turkish", tr)).toBe("Bekliyor · Çarşamba 01:00'de başlar");
    expect(holdText({ kind: "wait", atMs: at(30, 1, 0) }, now, "english", en)).toBe("Waiting · starts Wednesday at 01:00");
  });

  it("no time known", () => {
    expect(holdText({ kind: "wait", atMs: null }, now, "turkish", tr)).toBe("Bekliyor");
    expect(holdText({ kind: "paused", atMs: null }, now, "english", en)).toBe("Paused");
  });
});

describe("startSentence", () => {
  const now = at(28, 18, 40);

  it("Hemen says nothing", () => {
    expect(startSentence(DEFAULT_SCHEDULE, open, now, "turkish", tr)).toBeNull();
  });

  it("Bir kez: today or tomorrow", () => {
    const today = { ...DEFAULT_SCHEDULE, mode: "once" as const, onceMin: 1380, onceAt: "2026-12-28T23:00:00" };
    expect(startSentence(today, closed(at(28, 23)), now, "turkish", tr)).toBe("Bugün 23:00'te başlar.");
    const tomorrow = { ...DEFAULT_SCHEDULE, mode: "once" as const, onceAt: "2026-12-29T02:00:00" };
    expect(startSentence(tomorrow, closed(at(29, 2)), now, "turkish", tr)).toBe("Yarın 02:00'de başlar.");
    expect(startSentence(tomorrow, closed(at(29, 2)), now, "english", en)).toBe("Starts tomorrow at 02:00.");
  });

  it("Her gün: the window, and when it starts while closed", () => {
    const weekdays = { ...DEFAULT_SCHEDULE, mode: "daily" as const, days: 0b001_1111 };
    expect(startSentence(weekdays, closed(at(29, 1)), now, "turkish", tr)).toBe(
      "Hafta içi 01:00–07:00 arası iner (6 sa 20 dk sonra başlar)."
    );
    expect(startSentence(weekdays, open, now, "turkish", tr)).toBe("Hafta içi 01:00–07:00 arası iner.");
    expect(startSentence(weekdays, closed(at(29, 1)), now, "english", en)).toBe(
      "Weekdays: downloads run 01:00–07:00 (starts in 6 h 20 min)."
    );
  });
});

describe("stripSegments", () => {
  it("one piece, or two across midnight", () => {
    expect(stripSegments(60, 420)).toEqual([[60, 420]]);
    expect(stripSegments(1380, 420)).toEqual([
      [1380, 1440],
      [0, 420]
    ]);
  });
});
