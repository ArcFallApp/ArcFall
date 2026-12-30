// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { NewYearClock } from "./NewYearClock";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { useSettingsStore } from "../../features/settings/useSettingsStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const moments = () => useDecorMoments.getState();
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("NewYearClock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
    useDecorMoments.setState({ countdown: null, newYear: null });
  });

  it("counts 10…1 and fires the new year at midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 45));
    render(<NewYearClock />);
    expect(moments().countdown).toBeNull();
    advance(5000);
    expect(moments().countdown).toBe(10);
    advance(1000);
    expect(moments().countdown).toBe(9);
    advance(8500); // 23:59:59.5
    expect(moments().countdown).toBe(1);
    expect(moments().newYear).toBeNull();
    advance(500);
    expect(moments().countdown).toBeNull();
    expect(moments().newYear).toEqual({ at: new Date(2027, 0, 1).getTime(), dayKey: "2027-01-01" });
  });

  it("dev midnight (__decorNewYear) fires as 1 January, like the real one", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 15, 0, 0));
    render(<NewYearClock />);
    act(() => (window as any).__decorNewYear(12));
    advance(12_500);
    expect(moments().newYear?.dayKey).toBe("2027-01-01");
  });

  it("opened after midnight (no countdown seen): no new year moment", () => {
    vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 2));
    render(<NewYearClock />);
    advance(10_000);
    expect(moments().newYear).toBeNull();
    expect(moments().countdown).toBeNull();
  });

  it("moments off: no countdown, no midnight", () => {
    setApp({ decorations: true, reduceMotion: false, decorMoments: false });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 45));
    render(<NewYearClock />);
    advance(8000);
    expect(moments().countdown).toBeNull();
    advance(10_000);
    expect(moments().newYear).toBeNull();
  });

  it("reduce motion: no countdown at all", () => {
    setApp({ decorations: true, reduceMotion: true });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 45));
    render(<NewYearClock />);
    advance(8000);
    expect(moments().countdown).toBeNull();
    advance(10_000);
    expect(moments().newYear).toBeNull();
  });

  it("decorations turned off mid-countdown: the number goes at once, nothing fires", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 52));
    render(<NewYearClock />);
    expect(moments().countdown).toBe(8);
    act(() => setApp({ decorations: false, reduceMotion: false }));
    expect(moments().countdown).toBeNull();
    advance(10_000);
    expect(moments().newYear).toBeNull();
  });

  it("a sleep across midnight: on focus the count is gone and nothing fires late", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 55));
    render(<NewYearClock />);
    expect(moments().countdown).toBe(5);
    vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 30));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(moments().countdown).toBeNull();
    expect(moments().newYear).toBeNull();
  });

  it("a long wait before midnight is re-checked within 60 s, so a late timer cannot miss the count", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 22, 0, 0));
    render(<NewYearClock />);
    // The wall clock runs ahead of the pending timer (a suspend while visible but unfocused).
    vi.setSystemTime(new Date(2026, 11, 31, 23, 58, 55));
    advance(60_000); // 23:59:55
    expect(moments().countdown).toBe(5);
  });

  it("another day: nothing", () => {
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59, 55));
    render(<NewYearClock />);
    advance(10_000);
    expect(moments().countdown).toBeNull();
    expect(moments().newYear).toBeNull();
  });
});
