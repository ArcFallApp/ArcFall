// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_MS, startFrameLoop } from "./frameLoop";

let hidden = false;
let focused = true;
let raf: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  hidden = false;
  focused = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (hidden ? "hidden" : "visible"));
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 7);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startFrameLoop", () => {
  it("runs every frame while the window is in front", () => {
    const frame = vi.fn();
    startFrameLoop(frame);
    expect(raf).toHaveBeenCalledTimes(1);
    (raf.mock.calls[0][0] as FrameRequestCallback)(16);
    expect(frame).toHaveBeenCalledWith(16);
    expect(raf).toHaveBeenCalledTimes(2);
  });

  it("keeps every frame while the window shows but another window has the focus", () => {
    focused = false;
    const frame = vi.fn();
    startFrameLoop(frame);
    expect(raf).toHaveBeenCalledTimes(1);
    (raf.mock.calls[0][0] as FrameRequestCallback)(16);
    expect(frame).toHaveBeenCalledWith(16);
    expect(raf).toHaveBeenCalledTimes(2);
  });

  it("slows to a few frames a second while hidden (in the tray), and speeds up on return", () => {
    hidden = true;
    const frame = vi.fn();
    startFrameLoop(frame);
    expect(raf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(AWAY_MS - 1);
    expect(frame).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(frame).toHaveBeenCalledTimes(1);
    hidden = false;
    vi.advanceTimersByTime(AWAY_MS);
    expect(raf).toHaveBeenCalledTimes(1);
  });

  it("stopping cancels the next frame, in front or away", () => {
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    const a = vi.fn();
    startFrameLoop(a)();
    expect(cancel).toHaveBeenCalledWith(7);
    hidden = true;
    const b = vi.fn();
    startFrameLoop(b)();
    vi.advanceTimersByTime(AWAY_MS * 3);
    expect(b).not.toHaveBeenCalled();
  });
});
