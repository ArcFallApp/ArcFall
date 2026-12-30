import { describe, expect, it } from "vitest";
import { dayDecor, seasonOf } from "./dayDecor";

const RW = ["#e30a17", "#ffffff", "#e30a17", "#ffffff", "#e30a17"];
const GOLD = ["var(--accent)", "#d9a441", "var(--accent)", "#d9a441", "var(--accent)"];
const d = (m: number, day: number, y = 2026, h = 12, mi = 0, s = 0) => new Date(y, m - 1, day, h, mi, s);

describe("seasonOf", () => {
  it("names the season by month", () => {
    const got = Array.from({ length: 12 }, (_, i) => seasonOf(i + 1));
    expect(got).toEqual([
      "winter", "winter", "spring", "spring", "spring", "summer",
      "summer", "summer", "autumn", "autumn", "autumn", "winter"
    ]);
  });
});

describe("dayDecor special days", () => {
  const cases: Array<{
    date: Date; day: string; colors: string[]; flowing: boolean; icon: string; tone: string;
    beamMs: number | null; spark: string; noSnow: boolean; snow: boolean; opening: string | null;
  }> = [
    { date: d(10, 29), day: "oct29", colors: RW, flowing: true, icon: "moonStar", tone: "warm", beamMs: 2600, spark: "redWhite", noSnow: true, snow: false, opening: "oct29" },
    { date: d(4, 23), day: "apr23", colors: RW, flowing: true, icon: "moonStar", tone: "warm", beamMs: 2600, spark: "redWhite", noSnow: false, snow: false, opening: "apr23" },
    { date: d(5, 19), day: "may19", colors: RW, flowing: true, icon: "moonStar", tone: "warm", beamMs: 2600, spark: "redWhite", noSnow: false, snow: false, opening: null },
    { date: d(8, 30), day: "aug30", colors: RW, flowing: true, icon: "moonStar", tone: "warm", beamMs: 2600, spark: "redWhite", noSnow: false, snow: false, opening: null },
    { date: d(3, 18), day: "mar18", colors: RW, flowing: false, icon: "moonStar", tone: "muted", beamMs: 4200, spark: "plain", noSnow: false, snow: false, opening: null },
    { date: d(11, 10), day: "nov10", colors: ["#3a3a3a", "#5a5a5a", "#3a3a3a"], flowing: false, icon: "ribbon", tone: "grey", beamMs: null, spark: "plain", noSnow: true, snow: false, opening: null },
    { date: d(9, 26), day: "sep26", colors: GOLD, flowing: true, icon: "gokturk", tone: "warm", beamMs: 2600, spark: "firuze", noSnow: false, snow: false, opening: null },
    { date: d(12, 15), day: "dec15", colors: GOLD, flowing: true, icon: "gokturk", tone: "warm", beamMs: 2600, spark: "firuze", noSnow: false, snow: true, opening: null },
    { date: d(3, 21), day: "mar21", colors: ["#d9483b", "#e0a43a", "#7fb07a", "#e0a43a", "#d9483b"], flowing: true, icon: "tulip", tone: "warm", beamMs: 2600, spark: "firuze", noSnow: false, snow: false, opening: null },
    { date: d(5, 5), day: "hidrellez", colors: ["#c9566f", "#7fb07a", "#c9566f", "#7fb07a", "#c9566f"], flowing: true, icon: "rose", tone: "warm", beamMs: 2600, spark: "firuze", noSnow: false, snow: false, opening: null },
    { date: d(5, 6), day: "hidrellez", colors: ["#c9566f", "#7fb07a", "#c9566f", "#7fb07a", "#c9566f"], flowing: true, icon: "rose", tone: "warm", beamMs: 2600, spark: "firuze", noSnow: false, snow: false, opening: null },
    { date: d(12, 31), day: "newYear", colors: ["#e0b85a", "#f4efe4", "#e0b85a", "#f4efe4", "#e0b85a"], flowing: true, icon: "spark", tone: "warm", beamMs: 2600, spark: "gold", noSnow: false, snow: true, opening: null },
    { date: d(1, 1, 2027), day: "newYear", colors: ["#e0b85a", "#f4efe4", "#e0b85a", "#f4efe4", "#e0b85a"], flowing: true, icon: "spark", tone: "warm", beamMs: 2600, spark: "gold", noSnow: false, snow: true, opening: null }
  ];

  for (const c of cases) {
    it(`${c.day} on ${c.date.toDateString()} wears its table row`, () => {
      const r = dayDecor(c.date);
      expect(r.day).toBe(c.day);
      expect(r.line).toEqual({ colors: c.colors, flowing: c.flowing, thick: true });
      expect(r.greeting?.icon).toBe(c.icon);
      expect(r.greeting?.tone).toBe(c.tone);
      expect(r.greeting?.text.key).toBe(`decor.${c.day}.greet`);
      expect(r.bubble?.name.key).toBe(`decor.${c.day}.name`);
      expect(r.beamMs).toBe(c.beamMs);
      expect(r.sparkTone).toBe(c.spark);
      expect(r.noSnow).toBe(c.noSnow);
      expect(r.snow).toBe(c.snow);
      expect(r.opening).toBe(c.opening);
    });
  }

  it("10 November counts the years since 1938", () => {
    const r = dayDecor(d(11, 10));
    expect(r.bubble?.sub).toEqual({ key: "decor.nov10.sub", values: { n: 88 } });
    expect(r.heroFilter).toBe("grayscale(1) brightness(2.1) contrast(1.1)");
  });

  it("29 October counts from 1923", () => {
    expect(dayDecor(d(10, 29)).bubble?.sub).toEqual({ key: "decor.sub.since", values: { date: [29, 10, 1923], n: 103 } });
    expect(dayDecor(d(10, 29)).heroFilter).toBeNull();
  });

  it("the other days count from their own year", () => {
    expect(dayDecor(d(4, 23)).bubble?.sub.values).toEqual({ date: [23, 4, 1920], n: 106 });
    expect(dayDecor(d(5, 19)).bubble?.sub.values).toEqual({ date: [19, 5, 1919], n: 107 });
    expect(dayDecor(d(8, 30)).bubble?.sub.values).toEqual({ date: [30, 8, 1922], n: 104 });
    expect(dayDecor(d(3, 18)).bubble?.sub.values).toEqual({ date: [18, 3, 1915], n: 111 });
    expect(dayDecor(d(9, 26)).bubble?.sub.values).toEqual({ date: [26, 9, 1932], n: 94 });
    expect(dayDecor(d(12, 15)).bubble?.sub.values).toEqual({ date: [15, 12, 1893], n: 133 });
  });

  it("spring days carry their own second line", () => {
    expect(dayDecor(d(3, 21)).bubble?.sub).toEqual({ key: "decor.mar21.sub" });
    expect(dayDecor(d(5, 5)).bubble?.sub).toEqual({ key: "decor.hidrellez.sub" });
  });

  it("the new year is the coming one in December, this one in January", () => {
    const dec = dayDecor(d(12, 31, 2026));
    expect(dec.greeting?.text).toEqual({ key: "decor.newYear.greet", values: { y: 2027 } });
    expect(dec.bubble?.sub).toEqual({ key: "decor.newYear.sub", values: { y: 2027 } });
    const jan = dayDecor(d(1, 1, 2027));
    expect(jan.greeting?.text.values?.y).toBe(2027);
    expect(jan.bubble?.sub.values?.y).toBe(2027);
  });
});

describe("dayDecor New Year summary and snowman", () => {
  it("31 December sums up this year and wishes for the next", () => {
    const dec = dayDecor(d(12, 31, 2026));
    expect(dec.summaryYear).toBe(2026);
    expect(dec.snowman).toEqual({ key: "decor.newYear.snowman", values: { y: 2027 } });
  });
  it("1 January sums up the year just gone", () => {
    const jan = dayDecor(d(1, 1, 2027));
    expect(jan.summaryYear).toBe(2026);
    expect(jan.snowman).toEqual({ key: "decor.newYear.snowman", values: { y: 2027 } });
  });
  it("other days have neither", () => {
    expect(dayDecor(d(7, 15)).summaryYear).toBeNull();
    expect(dayDecor(d(7, 15)).snowman).toBeNull();
    expect(dayDecor(d(10, 29)).summaryYear).toBeNull();
    expect(dayDecor(d(10, 29)).snowman).toBeNull();
  });
});

describe("dayDecor ordinary days", () => {
  it("days next to special ones are ordinary", () => {
    for (const date of [d(10, 28), d(10, 30), d(5, 4), d(5, 7), d(11, 11)]) {
      expect(dayDecor(date).day).toBeNull();
    }
  });

  it("an ordinary day wears the season and nothing else", () => {
    const r = dayDecor(d(1, 20));
    expect(r).toEqual({
      season: "winter",
      day: null,
      line: { colors: ["var(--accent)", "#d6eef2", "#3d7fe0", "#d6eef2", "var(--accent)"], flowing: true, thick: false },
      greeting: null,
      bubble: null,
      beamMs: null,
      heroFilter: null,
      noSnow: false,
      snow: true,
      sparkTone: "firuze",
      opening: null,
      summaryYear: null,
      snowman: null
    });
  });

  it("each season has its colours", () => {
    expect(dayDecor(d(4, 10)).line.colors).toEqual(["var(--accent)", "#86cf8e", "var(--accent)", "#e3a3b8", "var(--accent)"]);
    expect(dayDecor(d(7, 10)).line.colors).toEqual(["var(--accent)", "#f2c14e", "var(--accent)", "#f2c14e", "var(--accent)"]);
    expect(dayDecor(d(10, 10)).line.colors).toEqual(["var(--accent)", "#d98a4a", "#b8553a", "#d98a4a", "var(--accent)"]);
  });

  it("15 December is still winter with snow", () => {
    const r = dayDecor(d(12, 15));
    expect(r.season).toBe("winter");
    expect(r.noSnow).toBe(false);
  });

  it("snow only in winter", () => {
    expect(dayDecor(new Date(2026, 0, 10)).snow).toBe(true);
    expect(dayDecor(new Date(2026, 1, 28)).snow).toBe(true);
    expect(dayDecor(new Date(2026, 2, 1)).snow).toBe(false);
    expect(dayDecor(new Date(2026, 6, 15)).snow).toBe(false);
    expect(dayDecor(new Date(2026, 10, 20)).snow).toBe(false);
    expect(dayDecor(new Date(2026, 11, 2)).snow).toBe(true);
  });

  it("the whole local day counts, from 00:00:00 to 23:59:59", () => {
    expect(dayDecor(d(10, 29, 2026, 0, 0, 0)).day).toBe("oct29");
    expect(dayDecor(d(10, 29, 2026, 23, 59, 59)).day).toBe("oct29");
    expect(dayDecor(d(10, 28, 2026, 23, 59, 59)).day).toBeNull();
  });
});
