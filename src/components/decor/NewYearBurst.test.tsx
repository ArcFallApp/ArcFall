// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { NewYearBurst } from "./NewYearBurst";

const layer = () => document.body.querySelector("[data-newyear-burst]") as HTMLElement | null;

describe("NewYearBurst", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("nothing before a run", () => {
    render(<NewYearBurst img={document.createElement("img")} run={0} />);
    expect(layer()).toBeNull();
  });

  it("a run puts a click-through layer on the body and takes it away within 4 s", () => {
    const { rerender } = render(<NewYearBurst img={document.createElement("img")} run={0} />);
    rerender(<NewYearBurst img={document.createElement("img")} run={1} />);
    expect(layer()).not.toBeNull();
    expect(layer()!.parentElement).toBe(document.body);
    expect(layer()!.getAttribute("aria-hidden")).toBe("true");
    expect(layer()!.style.pointerEvents).toBe("none");
    act(() => void vi.advanceTimersByTime(4000));
    expect(layer()).toBeNull();
  });

  it("unmounted mid-burst: no timer or frame left behind", () => {
    const { rerender, unmount } = render(<NewYearBurst img={document.createElement("img")} run={0} />);
    rerender(<NewYearBurst img={document.createElement("img")} run={1} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(layer()).toBeNull();
  });
});
