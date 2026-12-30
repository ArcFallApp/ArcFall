// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ipc } from "./index";

afterEach(() => {
  delete (window as any).arcfallAPI;
});

const schedule = {
  mode: "daily",
  onceMin: 120,
  onceAt: null,
  startMin: 60,
  endMin: 420,
  days: 127,
  pauseAtEnd: true,
  trayHintShown: false
};

describe("start schedule IPC", () => {
  it("passes the setting to the app and returns what it saved", async () => {
    const startScheduleSet = vi.fn(async (s: unknown) => s);
    (window as any).arcfallAPI = { startScheduleSet };
    await expect(ipc.startScheduleSet(schedule as any)).resolves.toEqual(schedule);
    expect(startScheduleSet).toHaveBeenCalledWith(schedule);
  });

  it("refuses a malformed setting before it leaves", async () => {
    await expect(ipc.startScheduleSet({ ...schedule, mode: "sometimes" } as any)).rejects.toThrow();
    await expect(ipc.startScheduleSet({ ...schedule, startMin: 1440 } as any)).rejects.toThrow();
  });

  it("without the app the gate is open and the setting is the default", async () => {
    await expect(ipc.downloadGateGet()).resolves.toEqual({ open: true, opensAtMs: null, startNow: [], schedulePaused: [] });
    await expect(ipc.startScheduleGet()).resolves.toMatchObject({ mode: "now" });
    await expect(ipc.downloadStartNow({ id: "a" })).resolves.toBe(false);
  });

  it("forwards only well-formed gate and schedule events", () => {
    const listeners: Record<string, (raw: unknown) => void> = {};
    (window as any).arcfallAPI = {
      onGate: (l: (raw: unknown) => void) => ((listeners.gate = l), () => {}),
      onScheduleChanged: (l: (raw: unknown) => void) => ((listeners.changed = l), () => {})
    };
    const gates: unknown[] = [];
    const schedules: unknown[] = [];
    ipc.onGate(g => gates.push(g));
    ipc.onScheduleChanged(s => schedules.push(s));
    listeners.gate({ open: "no" });
    listeners.gate({ open: false, opensAtMs: 5, startNow: ["a"], schedulePaused: [] });
    listeners.changed({ mode: "later" });
    listeners.changed(schedule);
    expect(gates).toEqual([{ open: false, opensAtMs: 5, startNow: ["a"], schedulePaused: [] }]);
    expect(schedules).toEqual([schedule]);
  });
});
