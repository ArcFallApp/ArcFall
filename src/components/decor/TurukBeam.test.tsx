// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TurukBeam } from "./TurukBeam";
import { resetBeamGate } from "./beamGate";
import { EmptyHero } from "../app/EmptyHero";
import { useSettingsStore } from "../../features/settings/useSettingsStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const beam = () => document.querySelector("canvas[data-turuk-beam]");

beforeEach(() => {
  // jsdom has no 2D canvas; the beam must cope (it draws nothing, the canvas still comes and goes).
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  resetBeamGate();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setApp(null);
});

describe("TurukBeam", () => {
  it("each new run is one pass that ends after its duration", () => {
    vi.useFakeTimers();
    const img = document.createElement("img");
    const { rerender } = render(<TurukBeam img={img} durationMs={2600} run={0} />);
    expect(beam()).toBeNull();
    rerender(<TurukBeam img={img} durationMs={2600} run={1} />);
    expect(beam()).not.toBeNull();
    expect((beam() as HTMLElement).className).toContain("pointer-events-none");
    act(() => { vi.advanceTimersByTime(2700); });
    expect(beam()).toBeNull();
  });

  it("skips the pass, without throwing, when the image cannot be read back (tainted canvas)", () => {
    vi.useFakeTimers();
    const g = {
      drawImage: vi.fn(),
      getImageData: () => { throw new DOMException("tainted", "SecurityError"); },
      setTransform: vi.fn(),
      clearRect: vi.fn()
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(g as any);
    const img = document.createElement("img");
    img.width = 330;
    img.height = 138;
    img.src = "https://elsewhere.example/turuk.webp";
    Object.defineProperty(img, "complete", { value: true });
    const { rerender } = render(<TurukBeam img={img} durationMs={2600} run={0} />);
    expect(() => rerender(<TurukBeam img={img} durationMs={2600} run={1} />)).not.toThrow();
    act(() => { vi.advanceTimersByTime(2700); });
    expect(beam()).toBeNull();
  });

  it("counts its duration from when the image has loaded", () => {
    vi.useFakeTimers();
    const img = document.createElement("img");
    Object.defineProperty(img, "complete", { value: false });
    const { rerender } = render(<TurukBeam img={img} durationMs={2600} run={0} />);
    rerender(<TurukBeam img={img} durationMs={2600} run={1} />);
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => { img.dispatchEvent(new Event("load")); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(beam()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1700); });
    expect(beam()).toBeNull();
  });

  it("leaves nothing behind when it goes away half way", () => {
    vi.useFakeTimers();
    const img = document.createElement("img");
    const { rerender, unmount } = render(<TurukBeam img={img} durationMs={2600} run={0} />);
    rerender(<TurukBeam img={img} durationMs={2600} run={1} />);
    act(() => { vi.advanceTimersByTime(1000); });
    unmount();
    expect(beam()).toBeNull();
  });
});

describe("EmptyHero beam", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  it("passes once when Türük first shows on a special day, not again when it shows again", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: false });
    const first = render(<EmptyHero version="1.1.0" />);
    expect(beam()).not.toBeNull();
    first.unmount();
    render(<EmptyHero version="1.1.0" />);
    expect(beam()).toBeNull();
  });

  it("passes again on hover, but not closer than 10 s to the last pass", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: false });
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const { unmount } = render(<EmptyHero version="1.1.0" />);
    unmount(); // the day's own pass has played
    render(<EmptyHero version="1.1.0" />);
    const turuk = document.querySelector("[data-turuk]") as HTMLElement;
    clock.mockReturnValue(5_000);
    fireEvent.mouseEnter(turuk);
    expect(beam()).toBeNull();
    fireEvent.mouseLeave(turuk);
    clock.mockReturnValue(10_000);
    fireEvent.mouseEnter(turuk);
    expect(beam()).not.toBeNull();
  });

  it("never on an ordinary day", () => {
    vi.setSystemTime(new Date(2026, 10, 12, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<EmptyHero version="1.1.0" />);
    expect(beam()).toBeNull();
  });

  it("waits while the window is hidden or minimised (it has no focus there) and passes when it comes back", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: false });
    // WebView2 keeps visibilityState "visible" in the tray and minimised; only focus tells.
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    render(<EmptyHero version="1.1.0" />);
    expect(beam()).toBeNull();
    focused.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(beam()).not.toBeNull();
  });

  it("never with reduce motion", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: true });
    render(<EmptyHero version="1.1.0" />);
    expect(beam()).toBeNull();
  });
});
