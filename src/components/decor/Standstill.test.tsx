// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Standstill } from "./Standstill";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useMenuStore } from "../../store/useMenu";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const on = () => useDecorMoments.getState().standstill;
const veil = () => document.body.querySelector("[data-standstill-veil]") as HTMLElement | null;
const advance = (ms: number) => act(() => {
  vi.advanceTimersByTime(ms);
});

describe("Standstill", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useMenuStore.setState({ language: "turkish" });
    setApp({ decorations: true, reduceMotion: false });
    useDecorMoments.setState({ standstill: false, opening: null });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
    useDecorMoments.setState({ standstill: false });
  });

  it("starts at 09.05 on 10 November, holds a minute, then everything comes back", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 9, 4, 58));
    render(<Standstill />);
    expect(on()).toBe(false);
    expect(veil()).toBeNull();
    advance(2000);
    expect(on()).toBe(true);
    expect(document.body.textContent).toContain("Saygı duruşu");
    expect(veil()!.style.pointerEvents).toBe("none");
    expect(veil()!.getAttribute("aria-hidden")).toBe("true");
    advance(60_000);
    expect(on()).toBe(false);
    expect(veil()).not.toBeNull(); // fading back
    advance(6500);
    expect(veil()).toBeNull();
  });

  it("joins for what is left of the minute when opened during it", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 40));
    render(<Standstill />);
    expect(on()).toBe(true);
    advance(20_000);
    expect(on()).toBe(false);
  });

  it("not after 09.06, not on another day, not with decorations off", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 9, 7));
    const a = render(<Standstill />);
    advance(120_000);
    expect(on()).toBe(false);
    a.unmount();
    vi.setSystemTime(new Date(2026, 10, 11, 9, 4, 59));
    const b = render(<Standstill />);
    advance(5000);
    expect(on()).toBe(false);
    b.unmount();
    setApp({ decorations: false, reduceMotion: false });
    vi.setSystemTime(new Date(2026, 10, 10, 9, 4, 59));
    render(<Standstill />);
    advance(5000);
    expect(on()).toBe(false);
  });

  it("catches up when the window comes back after the timer slept", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 9, 3));
    render(<Standstill />);
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 10)); // the clock jumped, no timer fired
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(on()).toBe(true);
  });

  it("moves the veil and the words when the window resizes or Türük shows mid-minute", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 1));
    render(<Standstill />);
    const words = () => veil()!.nextElementSibling as HTMLElement;
    expect(words().style.left).toBe(`${window.innerWidth / 2}px`);
    const wide = window.innerWidth + 200;
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(wide);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(words().style.left).toBe(`${wide / 2}px`);
    // The queue empties: Türük and the buttons under it show.
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
    const hero = document.createElement("div");
    hero.setAttribute("data-turuk", "");
    hero.getBoundingClientRect = () => rect(100, 100, 330, 138);
    const quietEl = document.createElement("div");
    quietEl.setAttribute("data-hero-quiet", "");
    quietEl.getBoundingClientRect = () => rect(200, 260, 120, 80);
    document.body.append(hero, quietEl);
    advance(600);
    expect(words().style.left).toBe("260px");
    expect(words().style.top).toBe("300px");
    expect(veil()!.style.background).toContain("radial-gradient");
    hero.remove();
    quietEl.remove();
  });

  it("speaks English on an English screen", () => {
    useMenuStore.setState({ language: "english" });
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 1));
    render(<Standstill />);
    expect(document.body.textContent).toContain("A moment of silence");
  });
  it("not with the moments setting off", () => {
    setApp({ decorations: true, reduceMotion: false, decorMoments: false });
    vi.setSystemTime(new Date(2026, 10, 10, 9, 4, 58));
    render(<Standstill />);
    advance(5000);
    expect(on()).toBe(false);
  });
});
