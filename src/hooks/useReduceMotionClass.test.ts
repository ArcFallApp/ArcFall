// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useReduceMotionClass } from "./useReduceMotionClass";

describe("useReduceMotionClass", () => {
  it("puts the app's Reduce motion setting on the root element, so CSS animations follow it too", () => {
    const { rerender, unmount } = renderHook(({ on }) => useReduceMotionClass(on), { initialProps: { on: true } });
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(true);
    rerender({ on: false });
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(false);
    rerender({ on: true });
    unmount();
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(false);
  });
});
