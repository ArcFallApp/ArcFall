// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDpr } from "./useDpr";

let listeners: Array<() => void> = [];
let queries: string[] = [];

const setDpr = (v: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: v });

beforeEach(() => {
  listeners = [];
  queries = [];
  setDpr(1);
  vi.stubGlobal("matchMedia", (q: string) => {
    queries.push(q);
    return {
      matches: true,
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
      removeEventListener: (_: string, cb: () => void) => {
        listeners = listeners.filter(l => l !== cb);
      }
    };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setDpr(1);
});

describe("useDpr", () => {
  it("follows the screen's scale when the window moves to another monitor", () => {
    const { result } = renderHook(() => useDpr());
    expect(result.current).toBe(1);
    expect(queries.at(-1)).toBe("(resolution: 1dppx)");
    setDpr(1.5);
    act(() => listeners.forEach(l => l()));
    expect(result.current).toBe(1.5);
    expect(queries.at(-1)).toBe("(resolution: 1.5dppx)");
    expect(listeners).toHaveLength(1);
  });

  it("stops listening when it goes away", () => {
    const { unmount } = renderHook(() => useDpr());
    unmount();
    expect(listeners).toHaveLength(0);
  });
});
