// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ipc } from "./index";

afterEach(() => {
  delete (window as any).arcfallAPI;
});

describe("when-done IPC", () => {
  it("refuses an unknown action", async () => {
    await expect(ipc.whenDoneStart({ action: "hibernate" } as any)).rejects.toThrow();
  });

  it("does nothing without the app", async () => {
    await expect(ipc.whenDoneStart({ action: "sleep" })).resolves.toBe(false);
    await expect(ipc.whenDoneCancel()).resolves.toBe(false);
    await expect(ipc.whenDoneNow()).resolves.toBe(false);
  });

  it("passes the action to the app", async () => {
    const whenDoneStart = vi.fn(async () => true);
    (window as any).arcfallAPI = { whenDoneStart };
    await expect(ipc.whenDoneStart({ action: "shutdown" })).resolves.toBe(true);
    expect(whenDoneStart).toHaveBeenCalledWith({ action: "shutdown" });
  });

  it("forwards only well-formed tick and result events", () => {
    const listeners: Record<string, (raw: unknown) => void> = {};
    (window as any).arcfallAPI = {
      onWhenDoneTick: (l: (raw: unknown) => void) => ((listeners.tick = l), () => {}),
      onWhenDoneResult: (l: (raw: unknown) => void) => ((listeners.result = l), () => {})
    };
    const ticks: number[] = [];
    const results: unknown[] = [];
    ipc.onWhenDoneTick(p => ticks.push(p.remaining));
    ipc.onWhenDoneResult(p => results.push(p));
    listeners.tick({ remaining: "x" });
    listeners.tick({ remaining: 42 });
    listeners.result({ action: "nap", ok: true });
    listeners.result({ action: "sleep", ok: false });
    expect(ticks).toEqual([42]);
    expect(results).toEqual([{ action: "sleep", ok: false }]);
  });

  it("refuses a timer outside whole minutes 1..1440", async () => {
    for (const minutes of [0, 1441, 1.5]) {
      await expect(ipc.timerStart({ action: "sleep", minutes })).rejects.toThrow();
    }
  });

  it("timer calls do nothing without the app", async () => {
    await expect(ipc.timerStart({ action: "sleep", minutes: 45 })).resolves.toBeNull();
    await expect(ipc.timerSetAction({ action: "shutdown" })).resolves.toBe(false);
  });

  it("passes the timer to the app and returns its end", async () => {
    const timerStart = vi.fn(async () => 1_700_000_000_000);
    const timerSetAction = vi.fn(async () => true);
    (window as any).arcfallAPI = { timerStart, timerSetAction };
    await expect(ipc.timerStart({ action: "shutdown", minutes: 45 })).resolves.toBe(1_700_000_000_000);
    expect(timerStart).toHaveBeenCalledWith({ action: "shutdown", minutes: 45 });
    await expect(ipc.timerSetAction({ action: "sleep" })).resolves.toBe(true);
    expect(timerSetAction).toHaveBeenCalledWith({ action: "sleep" });
  });

  it("forwards the expiry event", () => {
    let listener: (raw: unknown) => void = () => {};
    (window as any).arcfallAPI = { onWhenDoneExpired: (l: (raw: unknown) => void) => ((listener = l), () => {}) };
    const seen = vi.fn();
    ipc.onWhenDoneExpired(seen);
    listener({});
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
