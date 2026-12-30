// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useCardFinish, type FinishDecor } from "./useCardFinish";
import type { DownloadItem } from "../../types";

type Card = Pick<DownloadItem, "status" | "skipped" | "dryRun">;

const day: FinishDecor = { motion: true, sparkTone: "firuze", doneSpark: true };

/** The day is handed in (read once for the whole grid), not read by each card. */
function track(first: Card, decor: FinishDecor | null = day) {
  return renderHook(({ c, d }: { c: Card; d: FinishDecor | null }) => useCardFinish(c, d), {
    initialProps: { c: first, d: decor }
  });
}

/** The card's state settles a moment before it plays (a late "already downloaded" can still stop it). */
const settle = () => act(() => void vi.advanceTimersByTime(250));

describe("useCardFinish", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("a card that finishes while shown plays once, in the tone it is handed", () => {
    const h = track({ status: "downloading" }, { motion: true, sparkTone: "gold", doneSpark: true });
    expect(h.result.current.run).toBe(0);
    h.rerender({ c: { status: "completed" }, d: { motion: true, sparkTone: "gold", doneSpark: true } });
    settle();
    expect(h.result.current).toEqual({ run: 1, tone: "gold" });
  });

  it("a card already finished when it is shown does not play", () => {
    const h = track({ status: "completed" });
    h.rerender({ c: { status: "completed" }, d: day });
    settle();
    expect(h.result.current.run).toBe(0);
  });

  it("an already-downloaded or trial card does not play", () => {
    const a = track({ status: "downloading" });
    a.rerender({ c: { status: "completed", skipped: "archive" }, d: day });
    settle();
    expect(a.result.current.run).toBe(0);
    const b = track({ status: "downloading", dryRun: true });
    b.rerender({ c: { status: "completed", dryRun: true }, d: day });
    settle();
    expect(b.result.current.run).toBe(0);
  });

  it("a failed card does not play", () => {
    const h = track({ status: "downloading" });
    h.rerender({ c: { status: "error" }, d: day });
    settle();
    expect(h.result.current.run).toBe(0);
  });

  it("a restarted card plays again when it finishes again", () => {
    const h = track({ status: "downloading" });
    h.rerender({ c: { status: "completed" }, d: day });
    settle();
    h.rerender({ c: { status: "queued" } as Card, d: day });
    settle();
    h.rerender({ c: { status: "downloading" }, d: day });
    settle();
    h.rerender({ c: { status: "completed" }, d: day });
    settle();
    expect(h.result.current.run).toBe(2);
  });

  it("reduce motion or decorations off (null): nothing plays", () => {
    const still: FinishDecor = { motion: false, sparkTone: "firuze", doneSpark: true };
    const a = track({ status: "downloading" }, still);
    a.rerender({ c: { status: "completed" }, d: still });
    settle();
    expect(a.result.current.run).toBe(0);
    const b = track({ status: "downloading" }, null);
    b.rerender({ c: { status: "completed" }, d: null });
    settle();
    expect(b.result.current.run).toBe(0);
  });

  it("an 'already downloaded' that lands just after the status still stops it", () => {
    const h = track({ status: "downloading" });
    h.rerender({ c: { status: "completed" }, d: day });
    h.rerender({ c: { status: "completed", skipped: "archive" }, d: day });
    settle();
    expect(h.result.current.run).toBe(0);
  });

  it("a status that flickers completed → downloading → completed plays once", () => {
    const h = track({ status: "downloading" });
    h.rerender({ c: { status: "completed" }, d: day });
    h.rerender({ c: { status: "downloading" }, d: day });
    h.rerender({ c: { status: "completed" }, d: day });
    settle();
    expect(h.result.current.run).toBe(1);
  });

  it("removed before it settles: no timer left behind", () => {
    const h = track({ status: "downloading" });
    h.rerender({ c: { status: "completed" }, d: day });
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("the finish sparkle setting off: nothing plays", () => {
    const off: FinishDecor = { motion: true, sparkTone: "firuze", doneSpark: false };
    const h = track({ status: "downloading" }, off);
    h.rerender({ c: { status: "completed" }, d: off });
    settle();
    expect(h.result.current.run).toBe(0);
  });
});
