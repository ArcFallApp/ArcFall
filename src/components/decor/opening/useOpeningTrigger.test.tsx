// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { OpeningStage } from "./OpeningStage";
import { useOpeningTrigger } from "./useOpeningTrigger";
import { useDecorMoments } from "../../../features/decor/useDecorMoments";
import { OPENING_SEEN_KEY } from "../../../features/decor/openingRule";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import { useWhatsNewStore } from "../../../features/whatsNew/useWhatsNewStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const opening = () => useDecorMoments.getState().opening;

describe("useOpeningTrigger", () => {
  let focused: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date(2026, 9, 29, 10));
    focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setApp({ decorations: true, reduceMotion: false });
    useWhatsNewStore.setState({ open: false, startupDone: true });
    useDecorMoments.setState({ opening: null, standstill: false, openingDecided: false, openingAwaitsHero: false });
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
  });

  it("plays 29 October on the day's first launch and remembers the day", () => {
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toEqual({ kind: "oct29", heroHidden: false, quietHidden: true, quick: false });
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBe("2026-10-29");
  });

  it("says when the launch's decision is made, whether it plays or not", () => {
    useDecorMoments.setState({ openingDecided: false });
    focused.mockReturnValue(false);
    renderHook(() => useOpeningTrigger(true));
    expect(useDecorMoments.getState().openingDecided).toBe(false);
    focused.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(useDecorMoments.getState().openingDecided).toBe(true);
    cleanup();
    useDecorMoments.setState({ opening: null, openingDecided: false });
    renderHook(() => useOpeningTrigger(false));
    expect(useDecorMoments.getState().openingDecided).toBe(true);
  });

  it("does not play a second time the same day", () => {
    localStorage.setItem(OPENING_SEEN_KEY, "2026-10-29");
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
  });

  it("when the queue hides Türük at launch, plays the moment it empties", () => {
    const { rerender } = renderHook(({ shown }) => useOpeningTrigger(shown), { initialProps: { shown: false } });
    expect(opening()).toBeNull();
    // Meanwhile nothing waits on the cards' screen (the greeting shows); Türük's own pieces wait.
    expect(useDecorMoments.getState()).toMatchObject({ openingDecided: true, openingAwaitsHero: true });
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBeNull();
    rerender({ shown: true });
    expect(opening()?.kind).toBe("oct29");
    expect(useDecorMoments.getState().openingAwaitsHero).toBe(false);
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBe("2026-10-29");
  });

  it("plays when Türük and the stage mount together as the queue empties (strict mode too)", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    function Screen({ shown }: { shown: boolean }) {
      useOpeningTrigger(shown);
      return shown ? <OpeningStage /> : null;
    }
    const { rerender } = render(<StrictMode><Screen shown={false} /></StrictMode>);
    rerender(<StrictMode><Screen shown={true} /></StrictMode>);
    expect(opening()?.kind).toBe("oct29");
  });

  it("Türük leaving the screen (the queue filling) ends a running opening", () => {
    const { rerender } = renderHook(({ shown }) => useOpeningTrigger(shown), { initialProps: { shown: true } });
    expect(opening()?.kind).toBe("oct29");
    rerender({ shown: false });
    expect(opening()).toBeNull();
  });

  it("if the queue never empties, the day stays unmarked for the next launch", () => {
    const { unmount } = renderHook(() => useOpeningTrigger(false));
    unmount();
    expect(opening()).toBeNull();
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBeNull();
  });

  it("stops waiting for Türük when the day's opening goes away", () => {
    renderHook(() => useOpeningTrigger(false));
    expect(useDecorMoments.getState().openingAwaitsHero).toBe(true);
    act(() => setApp({ decorations: true, reduceMotion: true }));
    expect(useDecorMoments.getState().openingAwaitsHero).toBe(false);
  });

  it("waits for the window's first focus", () => {
    focused.mockReturnValue(false);
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
    focused.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(opening()?.kind).toBe("oct29");
  });

  it("waits while What's New is open", () => {
    useWhatsNewStore.setState({ open: true });
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
    act(() => useWhatsNewStore.setState({ open: false }));
    expect(opening()?.kind).toBe("oct29");
  });

  it("waits up to 3 s for What's New's startup check", () => {
    useWhatsNewStore.setState({ startupDone: false });
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
    act(() => vi.advanceTimersByTime(3000));
    expect(opening()?.kind).toBe("oct29");
  });

  it("not with reduce motion, and the day is not marked", () => {
    setApp({ decorations: true, reduceMotion: true });
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
    expect(localStorage.getItem(OPENING_SEEN_KEY)).toBeNull();
  });

  it("23 April plays its own opening; an ordinary day none", () => {
    vi.setSystemTime(new Date(2026, 3, 23, 10));
    const a = renderHook(() => useOpeningTrigger(true));
    expect(opening()?.kind).toBe("apr23");
    a.unmount();
    useDecorMoments.setState({ opening: null });
    vi.setSystemTime(new Date(2026, 6, 15, 10));
    renderHook(() => useOpeningTrigger(true));
    expect(opening()).toBeNull();
  });
});
