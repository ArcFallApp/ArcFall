// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { OpeningStage } from "./OpeningStage";
import { useDecorMoments } from "../../../features/decor/useDecorMoments";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const state = () => useDecorMoments.getState().opening;
// In steps: React mounts what a timer revealed (the typewriter, the pen) between them, as it does live.
const advance = async (ms: number) => {
  for (let left = ms; left >= 0; left -= 100) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(100, left));
    });
    if (left < 100) break;
  }
};

describe("OpeningStage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
    useDecorMoments.setState({ opening: null });
  });

  const start = (kind: "oct29" | "apr23", date: Date) => {
    vi.setSystemTime(date);
    useDecorMoments.setState({ opening: { kind, heroHidden: false, quietHidden: true, quick: false } });
    return render(<OpeningStage />);
  };

  it("29 October: Türük fades, the words, then the signature, then everything comes back", async () => {
    const { container } = start("oct29", new Date(2026, 9, 29, 10));
    expect(container.querySelector("[aria-hidden]")).not.toBeNull();
    await advance(499);
    expect(state()?.heroHidden).toBe(false);
    await advance(1);
    expect(state()?.heroHidden).toBe(true);
    await advance(12_000);
    expect(container.querySelector("[data-signature]")).not.toBeNull();
    await advance(60_000);
    expect(state()).toBeNull();
  });

  it("23 April writes only the words", async () => {
    const { container } = start("apr23", new Date(2026, 3, 23, 10));
    let sawWords = false;
    for (let t = 0; t < 30_000; t += 500) {
      await advance(500);
      if (container.querySelector("[data-ch]")) sawWords = true;
      expect(container.querySelector("[data-signature]")).toBeNull();
    }
    expect(sawWords).toBe(true);
    expect(state()).toBeNull();
  });

  it("a click or a key ends it softly and is not swallowed", async () => {
    start("oct29", new Date(2026, 9, 29, 10));
    await advance(4000);
    const ev = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    await advance(0);
    expect(state()).toMatchObject({ heroHidden: false, quietHidden: false, quick: true });
    await advance(600);
    expect(state()).toBeNull();
    fireEvent.keyDown(window, { key: "a" });
  });

  it("stops at once when decorations are switched off", async () => {
    start("oct29", new Date(2026, 9, 29, 10));
    await advance(2000);
    act(() => setApp({ decorations: false, reduceMotion: false }));
    expect(state()).toBeNull();
  });

  it("stops at once when reduce motion is switched on mid-opening", async () => {
    start("oct29", new Date(2026, 9, 29, 10));
    await advance(2000);
    act(() => setApp({ decorations: true, reduceMotion: true }));
    expect(state()).toBeNull();
  });
});
