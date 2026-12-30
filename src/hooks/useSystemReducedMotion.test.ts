// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSystemReducedMotion } from "./useSystemReducedMotion";

describe("useSystemReducedMotion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the system setting live, not only at mount", () => {
    let matches = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (q: string) => ({
      media: q,
      get matches() {
        return matches;
      },
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb)
    }));
    const { result, unmount } = renderHook(() => useSystemReducedMotion());
    expect(result.current).toBe(false);
    matches = true;
    act(() => listeners.forEach(cb => cb()));
    expect(result.current).toBe(true);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("is false where there is no matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result } = renderHook(() => useSystemReducedMotion());
    expect(result.current).toBe(false);
  });
});
