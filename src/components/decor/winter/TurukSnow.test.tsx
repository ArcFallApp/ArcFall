// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmptyHero } from "../../app/EmptyHero";
import { resetSnowTargets, snowTargets } from "./snowTargets";
import { resetBeamGate } from "../beamGate";
import { surfaceAt } from "./turukSurface";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const turuk = () => screen.getByAltText("Türük") as HTMLImageElement;
const box = () => turuk().closest("[data-turuk]") as HTMLElement;
const snow = () => document.querySelector("[data-turuk-snow]");
const winter = () => vi.setSystemTime(new Date(2026, 0, 10, 12));
let animate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  animate = vi.fn();
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  resetBeamGate();
  setApp({ decorations: true, reduceMotion: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetSnowTargets();
  setApp(null);
});

describe("Türük in winter", () => {
  it("wears the thin snow cap, pulled up 18 px, with the settling-snow layer", () => {
    winter();
    render(<EmptyHero version="1.1.0" />);
    expect(turuk().src).toContain("turuk-snow-thin");
    expect(turuk().getAttribute("height")).toBe("156");
    expect(box().style.marginTop).toBe("-18px");
    const c = snow() as HTMLElement;
    expect(c).not.toBeNull();
    expect(c.className).toContain("pointer-events-none");
    expect(c.getAttribute("aria-hidden")).toBe("true");
  });

  it("in summer is the plain stone, no snow layer", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    render(<EmptyHero version="1.1.0" />);
    expect(turuk().src).toContain("hero-turuk");
    expect(turuk().getAttribute("height")).toBe("138");
    expect(snow()).toBeNull();
  });

  it("with motion: a target for landing snow, and a click shakes it", () => {
    winter();
    render(<EmptyHero version="1.1.0" />);
    expect(snowTargets().length).toBe(1);
    fireEvent.click(box());
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("measures the stone once a frame, not once for each falling flake", () => {
    winter();
    render(<EmptyHero version="1.1.0" />);
    const measure = vi.spyOn(box(), "getBoundingClientRect");
    const t = snowTargets()[0];
    t.rect();
    for (let x = 0; x < 50; x++) t.surfaceY(x * 6);
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it("drawn at half size, snow lands on the stone's top at half the height too", () => {
    winter();
    render(<EmptyHero version="1.1.0" />);
    vi.spyOn(box(), "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 165, height: 78 } as DOMRect);
    const t = snowTargets()[0];
    t.rect();
    const x = 80;
    const s = surfaceAt(x * 2, 330, 156);
    expect(s).not.toBeNull();
    expect(t.surfaceY(x)).toBeCloseTo(s! / 2, 5);
  });

  it("takes no snow while something covers the stone", () => {
    winter();
    render(<EmptyHero version="1.1.0" />);
    const t = snowTargets()[0];
    t.rect();
    const cover = document.createElement("div");
    document.elementFromPoint = () => cover;
    expect(t.open!(160, 40)).toBe(false);
    document.elementFromPoint = () => turuk();
    expect(t.open!(160, 40)).toBe(true);
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it("with reduce motion: a still cap, no target, a click does nothing", () => {
    winter();
    setApp({ decorations: true, reduceMotion: true });
    render(<EmptyHero version="1.1.0" />);
    expect(snow()).not.toBeNull();
    expect(snowTargets().length).toBe(0);
    fireEvent.click(box());
    expect(animate).not.toHaveBeenCalled();
  });

  it("going away takes its target and its falling pieces with it", () => {
    winter();
    const r = render(<EmptyHero version="1.1.0" />);
    fireEvent.click(box());
    r.unmount();
    expect(snowTargets().length).toBe(0);
    expect(document.querySelector("[data-turuk-chunks]")).toBeNull();
  });

  it("a move to a screen of another scale rebuilds the snow layer sharp", () => {
    let change: (() => void) | null = null;
    // The scale query only: "reduce motion" stays off.
    vi.stubGlobal("matchMedia", (q: string) =>
      q.includes("reduced-motion")
        ? { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
        : { matches: true, addEventListener: (_: string, cb: () => void) => (change = cb), removeEventListener: () => {} }
    );
    winter();
    render(<EmptyHero version="1.1.0" />);
    const c = snow() as HTMLCanvasElement;
    expect(c.width).toBe(330);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    act(() => change?.());
    expect(c.width).toBe(660);
    expect(snowTargets().length).toBe(1);
  });

  it("10 November stays the grey plain stone", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    render(<EmptyHero version="1.1.0" />);
    expect(turuk().src).toContain("hero-turuk");
    expect(turuk().style.filter).toContain("grayscale");
    expect(snow()).toBeNull();
  });
});
