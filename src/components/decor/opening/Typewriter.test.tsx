// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Typewriter } from "./Typewriter";
import { SOZ_LINES, typeSchedule } from "./typeSchedule";

const measure = (s: string) => s.length * 10;

describe("Typewriter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const typed = (c: HTMLElement) => [...c.querySelectorAll("[data-ch]")].map(e => e.textContent).join("");

  it("shows nothing before the first key, then types both lines and calls onDone once", () => {
    const onDone = vi.fn();
    const { container } = render(<Typewriter lines={SOZ_LINES} size={30} lineGap={42} measure={measure} onDone={onDone} />);
    act(() => vi.advanceTimersByTime(1699));
    expect(typed(container)).toBe("");
    act(() => vi.advanceTimersByTime(1));
    expect(typed(container)).toBe("E");
    const { endAt } = typeSchedule(SOZ_LINES, () => 0.5);
    act(() => vi.advanceTimersByTime(endAt + 160 - 1700 - 1));
    expect(onDone).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(typed(container)).toBe(SOZ_LINES.join(""));
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5000));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("never takes a click and is hidden from screen readers", () => {
    const { container } = render(<Typewriter lines={SOZ_LINES} size={30} lineGap={42} measure={measure} onDone={() => {}} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.style.pointerEvents).toBe("none");
  });

  it("leaves no timers behind when unmounted", () => {
    const { unmount } = render(<Typewriter lines={SOZ_LINES} size={30} lineGap={42} measure={measure} onDone={() => {}} />);
    act(() => vi.advanceTimersByTime(2000));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
