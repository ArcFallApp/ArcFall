// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { EmptyHero } from "./EmptyHero";
import * as gate from "../decor/beamGate";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { ipc } from "../../lib/ipc";
import { useMenuStore } from "../../store/useMenu";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const quiet = () => document.querySelector("[data-hero-quiet]") as HTMLElement;
const turuk = () => document.querySelector("[data-turuk]") as HTMLElement;

describe("EmptyHero during the opening", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    gate.resetBeamGate();
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
    useDecorMoments.setState({ opening: null, standstill: false, openingAwaitsHero: false });
  });

  it("hides the buttons under Türük and Türük itself when asked", () => {
    useDecorMoments.setState({ opening: { kind: "oct29", heroHidden: true, quietHidden: true, quick: false } });
    render(<EmptyHero version="1.1.0" />);
    expect(quiet().style.opacity).toBe("0");
    expect(quiet().style.pointerEvents).toBe("none");
    expect(turuk().style.opacity).toBe("0");
    act(() => useDecorMoments.setState({ opening: null }));
    expect(quiet().style.opacity).toBe("1");
    expect(turuk().style.opacity).toBe("1");
  });

  it("at launch, before the opening is decided, holds the beam and the buttons under Türük", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    useDecorMoments.setState({ opening: null, openingDecided: false });
    render(<EmptyHero version="1.1.0" />);
    expect(take).not.toHaveBeenCalled();
    expect(quiet().style.opacity).toBe("0");
    act(() => useDecorMoments.setState({ openingDecided: true }));
    expect(take).toHaveBeenCalledTimes(1);
    expect(quiet().style.opacity).toBe("1");
    expect(quiet().style.transition).not.toContain("4.5s");
  });

  it("while Türük is hidden, a pointer on it opens no bubble and spends no hover beam", () => {
    const hoverTake = vi.spyOn(gate, "takeHoverBeam");
    const bubble = () => document.querySelector("[data-open]") as HTMLElement;
    useDecorMoments.setState({ opening: { kind: "oct29", heroHidden: false, quietHidden: true, quick: false } });
    render(<EmptyHero version="1.1.0" />);
    fireEvent.mouseEnter(turuk());
    act(() => useDecorMoments.setState({ opening: { kind: "oct29", heroHidden: true, quietHidden: true, quick: false } }));
    expect(turuk().style.pointerEvents).toBe("none");
    expect(bubble().dataset.open).toBe("false");
    fireEvent.mouseLeave(turuk());
    hoverTake.mockClear();
    fireEvent.mouseEnter(turuk());
    expect(hoverTake).not.toHaveBeenCalled();
    expect(bubble().dataset.open).toBe("false");
  });

  it("holds the beam and the buttons while today's opening waits for Türük to show", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    useDecorMoments.setState({ opening: null, openingDecided: true, openingAwaitsHero: true });
    render(<EmptyHero version="1.1.0" />);
    expect(take).not.toHaveBeenCalled();
    expect(quiet().style.opacity).toBe("0");
    act(() => useDecorMoments.setState({ openingAwaitsHero: false }));
    expect(take).toHaveBeenCalledTimes(1);
    expect(quiet().style.opacity).toBe("1");
  });

  it("holds the day's beam until the opening is over", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    useDecorMoments.setState({ opening: { kind: "oct29", heroHidden: false, quietHidden: true, quick: false } });
    render(<EmptyHero version="1.1.0" />);
    expect(take).not.toHaveBeenCalled();
    act(() => useDecorMoments.setState({ opening: null }));
    expect(take).toHaveBeenCalledTimes(1);
  });
});

describe("EmptyHero during the 09.05 standstill", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 10));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
    useDecorMoments.setState({ opening: null, standstill: false });
  });

  it("darkens Türük and hides the buttons for the minute, then the day's grey comes back", () => {
    render(<EmptyHero version="1.1.0" />);
    const img = () => document.querySelector('img[alt="Türük"]') as HTMLElement;
    expect(img().style.filter).toContain("brightness(2.1)");
    act(() => useDecorMoments.setState({ standstill: true }));
    expect(img().style.filter).toContain("brightness(1.7)");
    expect(quiet().style.opacity).toBe("0");
    // Out of the tab order and the accessibility tree too, not only unseen.
    expect(quiet().hasAttribute("inert")).toBe(true);
    expect(quiet().getAttribute("aria-hidden")).toBe("true");
    act(() => useDecorMoments.setState({ standstill: false }));
    expect(img().style.filter).toContain("brightness(2.1)");
    expect(quiet().style.opacity).toBe("1");
    expect(quiet().hasAttribute("inert")).toBe(false);
    expect(quiet().hasAttribute("aria-hidden")).toBe(false);
  });

  it("shows the day's grey at once when the settings arrive, easing only on the way back from the minute", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    setApp(null);
    render(<EmptyHero version="1.1.0" />);
    const img = () => document.querySelector('img[alt="Türük"]') as HTMLElement;
    act(() => setApp({ decorations: true, reduceMotion: false }));
    expect(img().style.filter).toContain("brightness(2.1)");
    expect(img().style.transition).toBe("");
    act(() => useDecorMoments.setState({ standstill: true }));
    act(() => useDecorMoments.setState({ standstill: false }));
    expect(img().style.transition).toContain("filter 5s");
    act(() => vi.advanceTimersByTime(6000));
    expect(img().style.transition).toBe("");
  });
});

describe("EmptyHero New Year summary", () => {
  const bubble = () => document.querySelector("[data-turuk-bubble]") as HTMLElement;
  beforeEach(() => {
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useMenuStore.setState({ language: "turkish" });
    gate.resetBeamGate();
    setApp({ decorations: true, reduceMotion: true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
  });

  const hover = async () => {
    render(<EmptyHero version="1.1.0" />);
    await act(async () => {
      fireEvent.mouseEnter(turuk());
      await Promise.resolve();
    });
  };

  it("adds this year's count under the day on hover", async () => {
    const get = vi.spyOn(ipc, "yearStatsGet").mockResolvedValue({ files: 3, bytes: 4e9 });
    await hover();
    expect(get).toHaveBeenCalledWith({ year: 2026 });
    expect(bubble().textContent).toContain("2026’da ArcFall ile 3 dosya indirdin · 4 GB");
  });

  it("nothing downloaded: no third line", async () => {
    vi.spyOn(ipc, "yearStatsGet").mockResolvedValue({ files: 0, bytes: 0 });
    await hover();
    expect(bubble().children.length).toBe(2);
  });

  it("a failed read: no third line", async () => {
    vi.spyOn(ipc, "yearStatsGet").mockRejectedValue(new Error("no"));
    await hover();
    expect(bubble().children.length).toBe(2);
  });
});

describe("EmptyHero at the New Year's midnight", () => {
  const burst = () => document.body.querySelector("[data-newyear-burst]");
  const beam = () => document.querySelector("[data-turuk-beam]");
  const M = new Date(2027, 0, 1).getTime();
  beforeEach(() => {
    useDecorMoments.setState({ openingDecided: true, newYear: null });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    // No focus at mount: the day's own pass waits, so only the midnight's pass is seen here
    // (focus() gives the window focus just before midnight, without a focus event).
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(ipc, "yearStatsGet").mockResolvedValue({ files: 0, bytes: 0 });
    gate.resetBeamGate();
    setApp({ decorations: true, reduceMotion: false });
  });
  const focus = () => vi.spyOn(document, "hasFocus").mockReturnValue(true);
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
    useDecorMoments.setState({ newYear: null, countdown: null });
  });

  it("midnight while Türük shows: the burst and one beam, taken as the new day's pass", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    render(<EmptyHero version="1.1.0" />);
    expect(burst()).toBeNull();
    focus();
    act(() => useDecorMoments.getState().fireNewYear(M, "2027-01-01"));
    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledWith("2027-01-01", expect.any(Number));
    expect(burst()).not.toBeNull();
    expect(beam()).not.toBeNull();
  });

  it("a midnight from before Türük showed brings no burst and takes no pass", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    useDecorMoments.getState().fireNewYear(M, "2027-01-01");
    render(<EmptyHero version="1.1.0" />);
    expect(burst()).toBeNull();
    expect(take).not.toHaveBeenCalledWith("2027-01-01", expect.any(Number));
  });

  it("a hover pass three seconds before: the burst comes, the beam does not", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    render(<EmptyHero version="1.1.0" />);
    gate.takeHoverBeam(performance.now() - 3000);
    focus();
    act(() => useDecorMoments.getState().fireNewYear(M, "2027-01-01"));
    expect(burst()).not.toBeNull();
    expect(take).toHaveReturnedWith(false);
    expect(beam()).toBeNull();
  });

  it("midnight in the tray (no focus): no unseen burst or beam, 1 January's own pass is kept", () => {
    const take = vi.spyOn(gate, "takeAutoBeam");
    render(<EmptyHero version="1.1.0" />);
    act(() => useDecorMoments.getState().fireNewYear(M, "2027-01-01"));
    expect(burst()).toBeNull();
    expect(beam()).toBeNull();
    expect(take).not.toHaveBeenCalledWith("2027-01-01", expect.any(Number));
  });

  it("midnight with a full queue: on 1 January Türük's own pass still comes once", () => {
    useDecorMoments.getState().fireNewYear(M, "2027-01-01");
    vi.setSystemTime(new Date(2027, 0, 1, 0, 5));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const take = vi.spyOn(gate, "takeAutoBeam");
    render(<EmptyHero version="1.1.0" />);
    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveReturnedWith(true);
    expect(burst()).toBeNull();
  });
  it("Türük's snow follows its setting at once: off → the plain picture, on → the snowy one", () => {
    vi.setSystemTime(new Date(2027, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false, decorTurukSnow: false });
    render(<EmptyHero version="1.0.0" />);
    const img = () => document.querySelector('img[alt="Türük"]') as HTMLImageElement;
    expect(img().getAttribute("height")).toBe("138");
    act(() => setApp({ decorations: true, reduceMotion: false, decorTurukSnow: true }));
    expect(img().getAttribute("height")).toBe("156");
  });
});

describe("EmptyHero centres Türük's letters, not its picture", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
  });

  // The stone sits 5.7 % of the picture's width left of its middle (both pictures, measured):
  // the box steps right by as much, so the letters stand over the button's middle.
  it.each([
    ["plain", false],
    ["snowy", true]
  ])("%s: the box steps 19 px right without a transform (fixed children stay on the page)", (_n, snow) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false, decorTurukSnow: snow });
    render(<EmptyHero version="1.0.0" />);
    expect(turuk().style.left).toBe("19px");
    expect(turuk().style.transform).toBe("");
  });
});

describe("EmptyHero links", () => {
  afterEach(() => cleanup());

  it("Idea or bug? opens the new-issue chooser on GitHub", () => {
    const { getByText } = render(<EmptyHero version="1.1.0" />);
    const link = getByText("Fikir mi, Sorun mu?").closest("a");
    expect(link?.getAttribute("href")).toBe("https://github.com/ArcFallApp/ArcFall/issues/new/choose");
    expect(link?.getAttribute("target")).toBe("_blank");
  });

  it("ends with the credit line, its name linking to the author (default language: Turkish)", () => {
    render(<EmptyHero version="1.1.0" />);
    const last = quiet().lastElementChild as HTMLElement;
    expect(last.textContent).toBe("mergenworks tarafından Türkiye'de sevgiyle yapıldı ❤️");
    expect(last.querySelector("a")?.getAttribute("href")).toBe("https://github.com/mergenworks");
  });

  it("no longer says cards stay until the app closes", () => {
    render(<EmptyHero version="1.1.0" />);
    expect(quiet().textContent).not.toContain("Kartlar uygulama kapanana kadar");
  });
});
