// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { WinterLanders } from "./WinterLanders";

const layer = () => document.querySelector("canvas[data-winter-landers]") as HTMLCanvasElement;
const setDpr = (v: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: v });
const ctx = new Proxy({}, { get: () => () => {}, set: () => true }) as unknown as CanvasRenderingContext2D;

let raf: ReturnType<typeof vi.spyOn>;
const nextFrame = () => (raf.mock.calls.at(-1)![0] as FrameRequestCallback)(performance.now());

beforeEach(() => {
  setDpr(1);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setDpr(1);
});

describe("WinterLanders", () => {
  it("a move to a screen of another scale resizes the layer sharp on the next frame", () => {
    render(<WinterLanders />);
    expect(layer().width).toBe(window.innerWidth);
    setDpr(2);
    nextFrame();
    expect(layer().width).toBe(window.innerWidth * 2);
    expect(layer().height).toBe(window.innerHeight * 2);
  });

  it("while the window is hidden in the tray it does not ask for every frame", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(<WinterLanders />);
    expect(raf).not.toHaveBeenCalled();
  });
});
