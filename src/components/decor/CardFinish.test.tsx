// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { BarGlint, CardEdgeGlow, DoneSparks, liveSparkCount } from "./CardFinish";

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const sparks = () => document.body.querySelectorAll("[data-done-sparks]");

/** A bar track on screen by default (jsdom's window is 1024 × 768). */
function anchor(at: { top: number; left: number } = { top: 300, left: 200 }) {
  const ref = createRef<HTMLElement>();
  const el = document.createElement("div");
  el.getBoundingClientRect = () => new DOMRect(at.left, at.top, 300, 6);
  document.body.appendChild(el);
  (ref as { current: HTMLElement | null }).current = el;
  return ref;
}

describe("CardFinish", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  describe("BarGlint", () => {
    it("nothing before a run", () => {
      const { container } = render(<BarGlint run={0} tone="firuze" />);
      expect(container.querySelector("[data-bar-glint]")).toBeNull();
    });

    it("runs along the bar once from 380 ms and is gone at 1180 ms", () => {
      const { container, rerender } = render(<BarGlint run={0} tone="firuze" />);
      rerender(<BarGlint run={1} tone="firuze" />);
      const glint = () => container.querySelector("[data-bar-glint]") as HTMLElement | null;
      expect(glint()).not.toBeNull();
      expect(glint()!.getAttribute("aria-hidden")).toBe("true");
      expect((glint()!.firstElementChild as HTMLElement).style.left).toBe("-30%");
      advance(380);
      expect((glint()!.firstElementChild as HTMLElement).style.left).toBe("100%");
      advance(800);
      expect(glint()).toBeNull();
    });

    it("a second run plays again", () => {
      const { container, rerender } = render(<BarGlint run={1} tone="firuze" />);
      advance(1200);
      rerender(<BarGlint run={2} tone="firuze" />);
      expect(container.querySelector("[data-bar-glint]")).not.toBeNull();
    });
  });

  describe("CardEdgeGlow", () => {
    it("lights the edge in the tone at 380 ms and is gone at 2500 ms", () => {
      const { container, rerender } = render(<CardEdgeGlow run={0} tone="gold" />);
      rerender(<CardEdgeGlow run={1} tone="gold" />);
      const glow = () => container.querySelector("[data-card-glow]") as HTMLElement | null;
      expect(glow()!.style.opacity).toBe("0");
      advance(380);
      expect(glow()!.getAttribute("style")).toMatch(/224,\s*184,\s*90/);
      expect(glow()!.style.opacity).toBe("1");
      expect(glow()!.style.pointerEvents).toBe("none");
      advance(700);
      expect(glow()!.style.opacity).toBe("0");
      advance(1420);
      expect(glow()).toBeNull();
    });
  });

  describe("DoneSparks", () => {
    it("a click-through canvas on the body from 760 ms to 2760 ms", () => {
      const ref = anchor();
      const { rerender } = render(<DoneSparks run={0} tone="firuze" anchorRef={ref} />);
      rerender(<DoneSparks run={1} tone="firuze" anchorRef={ref} />);
      advance(759);
      expect(sparks()).toHaveLength(0);
      advance(1);
      expect(sparks()).toHaveLength(1);
      const c = sparks()[0] as HTMLElement;
      expect(c.parentElement).toBe(document.body);
      expect(c.getAttribute("aria-hidden")).toBe("true");
      expect(c.style.pointerEvents).toBe("none");
      // Under an open dialog, the footer and the sticky controls (z 49-50), like the New Year burst.
      expect(Number(c.style.zIndex)).toBeLessThan(49);
      advance(2000);
      expect(sparks()).toHaveLength(0);
      expect(liveSparkCount()).toBe(0);
    });

    it.each([
      ["scrolled below the window", { top: 2000, left: 200 }],
      ["scrolled above the window", { top: -400, left: 200 }]
    ])("a card %s neither sparkles nor takes one of the four", (_, at) => {
      const ref = anchor(at);
      render(<DoneSparks run={1} tone="firuze" anchorRef={ref} />);
      advance(760);
      expect(sparks()).toHaveLength(0);
      expect(liveSparkCount()).toBe(0);
    });

    it("plain has no sparks", () => {
      const ref = anchor();
      const { rerender } = render(<DoneSparks run={0} tone="plain" anchorRef={ref} />);
      rerender(<DoneSparks run={1} tone="plain" anchorRef={ref} />);
      advance(760);
      expect(sparks()).toHaveLength(0);
    });

    it("at most four at once", () => {
      const ref = anchor();
      render(
        <>
          {[1, 2, 3, 4, 5, 6].map(k => (
            <DoneSparks key={k} run={1} tone="firuze" anchorRef={ref} />
          ))}
        </>
      );
      advance(760);
      expect(sparks()).toHaveLength(4);
      advance(2000);
      expect(sparks()).toHaveLength(0);
      expect(liveSparkCount()).toBe(0);
    });

    it("unmounted mid-sparkle: no canvas, timer or count left behind", () => {
      const ref = anchor();
      const { unmount } = render(<DoneSparks run={1} tone="firuze" anchorRef={ref} />);
      advance(800);
      expect(sparks()).toHaveLength(1);
      unmount();
      expect(sparks()).toHaveLength(0);
      expect(liveSparkCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a second run plays again", () => {
      const ref = anchor();
      const { rerender } = render(<DoneSparks run={1} tone="firuze" anchorRef={ref} />);
      advance(3000);
      rerender(<DoneSparks run={2} tone="firuze" anchorRef={ref} />);
      advance(760);
      expect(sparks()).toHaveLength(1);
    });
  });
});
