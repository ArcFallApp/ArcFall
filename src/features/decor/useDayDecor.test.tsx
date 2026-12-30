// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { DECOR_PREFS_ON, effectiveDecor, msUntilNextMidnight, todayFor, useDayDecor } from "./useDayDecor";
import { useSettingsStore } from "../settings/useSettingsStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });

describe("msUntilNextMidnight", () => {
  it("counts to the next local midnight", () => {
    expect(msUntilNextMidnight(new Date(2026, 9, 28, 23, 59, 0))).toBe(60_000);
  });
});

describe("todayFor", () => {
  afterEach(() => localStorage.removeItem("arcfall.decorDate"));

  it("takes a valid developer date, keeping the time", () => {
    localStorage.setItem("arcfall.decorDate", "2026-11-10");
    const got = todayFor(new Date(2026, 11, 26, 14, 30, 5));
    expect([got.getFullYear(), got.getMonth(), got.getDate(), got.getHours(), got.getMinutes()]).toEqual([2026, 10, 10, 14, 30]);
  });

  it("ignores a broken developer date", () => {
    for (const bad of ["2026-13-40", "2026-02-30", "yesterday"]) {
      localStorage.setItem("arcfall.decorDate", bad);
      const now = new Date(2026, 11, 26, 9, 0, 0);
      expect(todayFor(now).getTime()).toBe(now.getTime());
    }
  });
});

describe("useDayDecor", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
  });

  it("is null before the settings load and when decorations are off", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp(null);
    expect(renderHook(() => useDayDecor()).result.current).toBeNull();
    setApp({ decorations: false, reduceMotion: false });
    expect(renderHook(() => useDayDecor()).result.current).toBeNull();
  });

  it("reduce motion stops the line and the beam but keeps the colours", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: true });
    const r = renderHook(() => useDayDecor()).result.current!;
    expect(r.motion).toBe(false);
    expect(r.line.flowing).toBe(false);
    expect(r.beamMs).toBeNull();
    expect(r.line.colors[0]).toBe("#e30a17");
  });

  it("moves to the new day at midnight without a reload", () => {
    vi.setSystemTime(new Date(2026, 9, 28, 23, 59, 30));
    setApp({ decorations: true, reduceMotion: false });
    const { result } = renderHook(() => useDayDecor());
    expect(result.current!.day).toBeNull();
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(result.current!.day).toBe("oct29");
    expect(result.current!.motion).toBe(true);
  });

  it("carries the date it was computed for, so readers need no second clock", () => {
    vi.setSystemTime(new Date(2026, 9, 28, 23, 59, 30));
    setApp({ decorations: true, reduceMotion: false });
    const { result } = renderHook(() => useDayDecor());
    expect(result.current!.dateKey).toBe("2026-10-28");
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(result.current!.dateKey).toBe("2026-10-29");
  });

  it("finds the new day within a minute after sleep even with no focus or visibility event", () => {
    vi.setSystemTime(new Date(2026, 9, 28, 12));
    setApp({ decorations: true, reduceMotion: false });
    const { result } = renderHook(() => useDayDecor());
    // The clock jumped while asleep; the midnight timer is still hours away on the timer clock.
    vi.setSystemTime(new Date(2026, 9, 29, 8));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current!.day).toBe("oct29");
  });

  it("reads the new day when the window comes back (after sleep)", () => {
    vi.setSystemTime(new Date(2026, 9, 28, 12));
    setApp({ decorations: true, reduceMotion: false });
    const { result } = renderHook(() => useDayDecor());
    expect(result.current!.day).toBeNull();
    // The clock jumped while asleep; timers did not run.
    vi.setSystemTime(new Date(2026, 9, 29, 8));
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(result.current!.day).toBe("oct29");
  });
});

describe("effectiveDecor", () => {
  const ON = DECOR_PREFS_ON;

  it("special days off: 10 November is an ordinary autumn day (no grey, bubble, greeting)", () => {
    const r = effectiveDecor(new Date(2026, 10, 10, 12), { ...ON, decorSpecialDays: false }, true);
    expect(r.day).toBeNull();
    expect(r.heroFilter).toBeNull();
    expect(r.bubble).toBeNull();
    expect(r.greeting).toBeNull();
    expect(r.line.thick).toBe(false);
  });

  it("special days off: 15 December is an ordinary winter day, with its snow", () => {
    const r = effectiveDecor(new Date(2026, 11, 15, 12), { ...ON, decorSpecialDays: false }, true);
    expect(r.day).toBeNull();
    expect(r.snow).toBe(true);
    expect(r.snowfall).toBe(true);
  });

  it("moments off: 29 October keeps its greeting and beam but has no opening", () => {
    const r = effectiveDecor(new Date(2026, 9, 29, 12), { ...ON, decorMoments: false }, true);
    expect(r.opening).toBeNull();
    expect(r.moments).toBe(false);
    expect(r.greeting).not.toBeNull();
    expect(r.beamMs).toBe(2600);
    expect(effectiveDecor(new Date(2026, 9, 29, 12), ON, true).opening).toBe("oct29");
  });

  it("each winter snow follows its own setting", () => {
    const jan = new Date(2027, 0, 10, 12);
    const noTuruk = effectiveDecor(jan, { ...ON, decorTurukSnow: false }, true);
    expect([noTuruk.turukSnow, noTuruk.snowfall, noTuruk.urlSnow]).toEqual([false, true, "melt"]);
    expect(effectiveDecor(jan, { ...ON, decorUrlSnow: "still" }, true).urlSnow).toBe("still");
    expect(effectiveDecor(jan, { ...ON, decorUrlSnow: "off" }, true).urlSnow).toBeNull();
    expect(effectiveDecor(jan, { ...ON, decorSnowfall: false }, true).snowfall).toBe(false);
  });

  it("no winter, no snow whatever the settings", () => {
    const r = effectiveDecor(new Date(2026, 6, 15, 12), ON, true);
    expect([r.snowfall, r.turukSnow, r.urlSnow]).toEqual([false, false, null]);
  });

  it("without motion the line stands and the beam goes; the sparkle setting is passed on as it is", () => {
    const r = effectiveDecor(new Date(2026, 9, 29, 12), ON, false);
    expect(r.line.flowing).toBe(false);
    expect(r.beamMs).toBeNull();
    expect(r.doneSpark).toBe(true);
    expect(effectiveDecor(new Date(2026, 9, 29, 12), { ...ON, decorDoneSpark: false }, true).doneSpark).toBe(false);
  });
});

describe("useDayDecor and the decoration settings", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
  });

  it("a changed decoration setting gives a new object; an unrelated one keeps it", () => {
    vi.setSystemTime(new Date(2027, 0, 10, 12));
    const base = { decorations: true, reduceMotion: false, maxConcurrent: 3, ...DECOR_PREFS_ON };
    setApp(base);
    const h = renderHook(() => useDayDecor());
    const first = h.result.current!;
    expect(first.turukSnow).toBe(true);
    act(() => setApp({ ...base, maxConcurrent: 4 }));
    expect(h.result.current).toBe(first);
    act(() => setApp({ ...base, maxConcurrent: 4, decorTurukSnow: false }));
    expect(h.result.current).not.toBe(first);
    expect(h.result.current!.turukSnow).toBe(false);
  });
});
