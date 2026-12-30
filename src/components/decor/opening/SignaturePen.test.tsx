// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import penJson from "../../../../assets/decor/ataturk-imza-pen.json";
import { SignaturePen } from "./SignaturePen";
import { penTimeline, prepareStrokes, type PenData } from "./penPlan";

const total = penTimeline(prepareStrokes(penJson as PenData)).total;

describe("SignaturePen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("calls onDone once, 400 ms after the last stroke, even with no canvas context", () => {
    const onDone = vi.fn();
    render(<SignaturePen width={250} onDone={onDone} />);
    act(() => vi.advanceTimersByTime(Math.ceil(total) + 399));
    expect(onDone).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5000));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("never takes a click and is hidden from screen readers", () => {
    const { container } = render(<SignaturePen width={250} onDone={() => {}} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.style.pointerEvents).toBe("none");
  });

  it("leaves no timers or frames behind when unmounted", () => {
    const { unmount } = render(<SignaturePen width={250} onDone={() => {}} />);
    act(() => vi.advanceTimersByTime(500));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
