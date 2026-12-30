// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNow } from "./useNow";

const NOW = new Date(2026, 11, 27, 20, 47).getTime();

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe("useNow", () => {
  it("the first render after it turns on already has the current time", () => {
    const seen: Array<{ active: boolean; now: number }> = [];
    const { rerender } = renderHook(({ active }) => {
      const now = useNow(active);
      seen.push({ active, now });
      return now;
    }, { initialProps: { active: false } });
    // The panel stays open, off, for five minutes; then a length is picked.
    vi.setSystemTime(NOW + 5 * 60_000);
    rerender({ active: true });
    const first = seen.find(s => s.active);
    expect(first?.now).toBe(NOW + 5 * 60_000);
  });

  it("a render between its seconds (a new length picked) reads the clock, not the last second", () => {
    const { result, rerender } = renderHook(({ active }) => useNow(active), { initialProps: { active: true } });
    // 900 ms after the last refresh a pick re-renders the panel; the next refresh is 100 ms away.
    vi.setSystemTime(NOW + 900);
    rerender({ active: true });
    expect(result.current).toBe(NOW + 900);
  });
});
