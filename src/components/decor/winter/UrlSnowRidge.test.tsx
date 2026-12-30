// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { UrlSnowRidge } from "./UrlSnowRidge";
import { resetSnowTargets, snowTargets } from "./snowTargets";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import { queueMelt } from "./ridge";

vi.mock("./ridge", async importOriginal => {
  const real = await importOriginal<typeof import("./ridge")>();
  return { ...real, queueMelt: vi.fn(real.queueMelt) };
});

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const ridge = () => document.querySelector("canvas[data-url-snow]") as HTMLCanvasElement | null;

let roCallback: (() => void) | null = null;
let barWidth = 600;
let bar: HTMLDivElement;
let input: HTMLInputElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 10, 12));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  barWidth = 600;
  roCallback = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
  );
  bar = document.createElement("div");
  bar.getBoundingClientRect = () =>
    ({ left: 20, top: 100, width: barWidth, height: 56, right: 20 + barWidth, bottom: 156, x: 20, y: 100 }) as DOMRect;
  input = document.createElement("input");
  bar.appendChild(input);
  document.body.appendChild(bar);
  setApp({ decorations: true, reduceMotion: false });
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  bar.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetSnowTargets();
  setApp(null);
});

describe("UrlSnowRidge", () => {
  it("in winter sits on the bar's top edge, takes no clicks", () => {
    render(<UrlSnowRidge bar={bar} input={input} />);
    const c = ridge();
    expect(c).not.toBeNull();
    expect(c!.style.width).toBe("608px");
    expect(c!.className).toContain("pointer-events-none");
    expect(c!.getAttribute("aria-hidden")).toBe("true");
  });

  it("lives in the bar's own layer, under the header menus and the modals", () => {
    Object.defineProperty(bar, "offsetLeft", { configurable: true, value: 28 });
    Object.defineProperty(bar, "offsetTop", { configurable: true, value: 40 });
    const { container } = render(<UrlSnowRidge bar={bar} input={input} />);
    const c = ridge();
    expect(c).not.toBeNull();
    expect(c!.parentElement).not.toBe(document.body);
    expect(container.contains(c)).toBe(true);
    expect(c!.className).toContain("absolute");
    expect(c!.className).not.toContain("fixed");
    expect(c!.className).not.toMatch(/z-\[/);
    expect(c!.style.left).toBe("24px");
    expect(c!.style.top).toBe("27px");
  });

  it("is not there in summer, on 10 November or with decorations off", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    const a = render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).toBeNull();
    a.unmount();
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    const b = render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).toBeNull();
    b.unmount();
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: false, reduceMotion: false });
    render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).toBeNull();
  });

  it("follows the URL bar snow setting: off → none; still → no melting as you type; melt → melts", () => {
    setApp({ decorations: true, reduceMotion: false, decorUrlSnow: "off" });
    const a = render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).toBeNull();
    a.unmount();
    const listens = vi.spyOn(input, "addEventListener");
    const typed = () => listens.mock.calls.some(c => c[0] === "beforeinput");
    setApp({ decorations: true, reduceMotion: false, decorUrlSnow: "still" });
    const b = render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).not.toBeNull();
    expect(typed()).toBe(false);
    act(() => setApp({ decorations: true, reduceMotion: false, decorUrlSnow: "melt" }));
    expect(typed()).toBe(true);
    b.unmount();
  });

  it("switched to 'stays still' mid-melt, the melt already queued stops too", () => {
    setApp({ decorations: true, reduceMotion: false, decorUrlSnow: "melt" });
    render(<UrlSnowRidge bar={bar} input={input} />);
    vi.mocked(queueMelt).mockClear();
    fireEvent(input, new Event("beforeinput"));
    input.value = "abc";
    fireEvent.input(input);
    const ridgeObj = vi.mocked(queueMelt).mock.calls[0]?.[0];
    expect(ridgeObj?.melts.length).toBe(1);
    act(() => setApp({ decorations: true, reduceMotion: false, decorUrlSnow: "still" }));
    expect(ridgeObj!.melts.length).toBe(0);
  });

  it("with motion it is a target for landing snow, until it goes away", () => {
    const r = render(<UrlSnowRidge bar={bar} input={input} />);
    expect(snowTargets().length).toBe(1);
    r.unmount();
    expect(snowTargets().length).toBe(0);
  });

  it("takes no snow where something covers the bar (a menu, a window)", () => {
    render(<UrlSnowRidge bar={bar} input={input} />);
    const t = snowTargets()[0];
    const cover = document.createElement("div");
    document.elementFromPoint = () => cover;
    expect(t.open!(100, -3)).toBe(false);
    document.elementFromPoint = () => input;
    expect(t.open!(100, -3)).toBe(true);
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it("with reduce motion it stays still: no target", () => {
    setApp({ decorations: true, reduceMotion: true });
    render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).not.toBeNull();
    expect(snowTargets().length).toBe(0);
  });

  it("copes with a value set without an input event and with many keystrokes", () => {
    render(<UrlSnowRidge bar={bar} input={input} />);
    input.value = "x".repeat(500);
    expect(() => {
      for (let i = 0; i < 200; i++) fireEvent.input(input, { target: { value: "y".repeat(i) } });
    }).not.toThrow();
    expect(snowTargets().length).toBe(1);
  });

  it("while the window is hidden in the tray it does not ask for every frame", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    render(<UrlSnowRidge bar={bar} input={input} />);
    expect(ridge()).not.toBeNull();
    expect(raf).not.toHaveBeenCalled();
  });

  it("after the text is cleared or replaced without typing, the next keystroke counts as typing", () => {
    render(<UrlSnowRidge bar={bar} input={input} />);
    const type = (value: string) => {
      input.dispatchEvent(new Event("beforeinput"));
      fireEvent.input(input, { target: { value } });
    };
    type("abcdef");
    input.value = ""; // the clear (X) button
    vi.mocked(queueMelt).mockClear();
    type("a");
    expect(vi.mocked(queueMelt).mock.calls.at(-1)![2]).toBe(true);
    input.value = "a much longer pasted address"; // set by the app, no input event
    type("a much longer pasted addres");
    expect(vi.mocked(queueMelt).mock.calls.at(-1)![2]).toBe(false);
  });

  it("follows the bar when it gets wider", () => {
    render(<UrlSnowRidge bar={bar} input={input} />);
    barWidth = 900;
    act(() => roCallback?.());
    expect(ridge()!.style.width).toBe("908px");
  });

  it("a move to a screen of another scale redraws the canvas sharp, still and with motion", () => {
    let change: (() => void) | null = null;
    // The scale query only: "reduce motion" stays off.
    vi.stubGlobal("matchMedia", (q: string) =>
      q.includes("reduced-motion")
        ? { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
        : { matches: true, addEventListener: (_: string, cb: () => void) => (change = cb), removeEventListener: () => {} }
    );
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    for (const reduceMotion of [true, false]) {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
      setApp({ decorations: true, reduceMotion });
      const r = render(<UrlSnowRidge bar={bar} input={input} />);
      expect(ridge()!.width).toBe(608);
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
      act(() => change?.());
      if (!reduceMotion) raf.mock.calls.at(-1)![0](performance.now());
      expect(ridge()!.width).toBe(1216);
      r.unmount();
    }
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  });

  it("a resize keeps the running snow (same landing target, glints and drops) and resizes the canvas", () => {
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    render(<UrlSnowRidge bar={bar} input={input} />);
    const target = snowTargets()[0];
    barWidth = 900;
    act(() => roCallback?.());
    expect(snowTargets()).toEqual([target]);
    expect(target.rect()!.width).toBe(900);
    expect(cancel).not.toHaveBeenCalled();
    const frame = raf.mock.calls.at(-1)![0];
    frame(performance.now());
    expect(ridge()!.width).toBe(908);
  });
});
