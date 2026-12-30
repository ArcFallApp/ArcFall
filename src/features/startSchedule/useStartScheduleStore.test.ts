import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GateView, StartSchedule } from "../../lib/ipc/types";

const handlers = vi.hoisted(() => ({ gate: [] as Array<(g: any) => void>, changed: [] as Array<(s: any) => void> }));
const ipcMock = vi.hoisted(() => ({
  startScheduleGet: vi.fn(),
  startScheduleSet: vi.fn(),
  downloadStartNow: vi.fn(),
  downloadGateGet: vi.fn(),
  startScheduleTrayHintShown: vi.fn(),
  onGate: vi.fn((h: (g: any) => void) => (handlers.gate.push(h), () => {})),
  onScheduleChanged: vi.fn((h: (s: any) => void) => (handlers.changed.push(h), () => {}))
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useStartScheduleStore, startScheduleSync } = await import("./useStartScheduleStore");
const { DEFAULT_SCHEDULE } = await import("./scheduleModel");

const daily: StartSchedule = { ...DEFAULT_SCHEDULE, mode: "daily" };
const closedGate: GateView = { open: false, opensAtMs: 9, startNow: [], schedulePaused: [] };

beforeEach(() => {
  vi.clearAllMocks();
  handlers.gate.length = 0;
  handlers.changed.length = 0;
  useStartScheduleStore.setState({
    schedule: DEFAULT_SCHEDULE,
    gate: { open: true, opensAtMs: null, startNow: [], schedulePaused: [] },
    loaded: false,
    error: null
  });
});

describe("useStartScheduleStore", () => {
  it("load reads the setting and the gate", async () => {
    ipcMock.startScheduleGet.mockResolvedValue(daily);
    ipcMock.downloadGateGet.mockResolvedValue(closedGate);
    await useStartScheduleStore.getState().load();
    expect(useStartScheduleStore.getState()).toMatchObject({ schedule: daily, gate: closedGate, loaded: true });
  });

  it("a change made while the first load is on its way is not undone by its late answer", async () => {
    let answerGet!: (s: StartSchedule) => void;
    ipcMock.startScheduleGet.mockReturnValue(new Promise<StartSchedule>(r => (answerGet = r)));
    ipcMock.downloadGateGet.mockResolvedValue(closedGate);
    ipcMock.startScheduleSet.mockResolvedValue(daily);
    const loading = useStartScheduleStore.getState().load();
    await useStartScheduleStore.getState().update({ mode: "daily" });
    answerGet(DEFAULT_SCHEDULE); // read by Rust before the change was saved
    await loading;
    expect(useStartScheduleStore.getState()).toMatchObject({ schedule: daily, gate: closedGate, loaded: true });
  });

  it("a gate event that arrives while the first load is on its way is not undone by its late answer", async () => {
    startScheduleSync();
    let answerGate!: (g: GateView) => void;
    ipcMock.startScheduleGet.mockResolvedValue(daily);
    ipcMock.downloadGateGet.mockReturnValue(new Promise<GateView>(r => (answerGate = r)));
    const loading = useStartScheduleStore.getState().load();
    handlers.gate[0](closedGate);
    answerGate({ open: true, opensAtMs: null, startNow: [], schedulePaused: [] });
    await loading;
    expect(useStartScheduleStore.getState()).toMatchObject({ schedule: daily, gate: closedGate, loaded: true });
  });

  it("update writes what Rust returns", async () => {
    const saved = { ...daily, onceAt: null };
    ipcMock.startScheduleSet.mockResolvedValue(saved);
    await expect(useStartScheduleStore.getState().update({ mode: "daily" })).resolves.toBe(true);
    expect(ipcMock.startScheduleSet).toHaveBeenCalledWith({ ...DEFAULT_SCHEDULE, mode: "daily" });
    expect(useStartScheduleStore.getState().schedule).toEqual(saved);
    expect(useStartScheduleStore.getState().error).toBeNull();
  });

  it("a refused update keeps the old setting and names the reason", async () => {
    ipcMock.startScheduleSet.mockRejectedValue("same");
    await expect(useStartScheduleStore.getState().update({ startMin: 420 })).resolves.toBe(false);
    expect(useStartScheduleStore.getState().schedule).toEqual(DEFAULT_SCHEDULE);
    expect(useStartScheduleStore.getState().error).toBe("schedule.error.same");
  });

  it("an unexpected failure has its own message", async () => {
    ipcMock.startScheduleSet.mockRejectedValue(new Error("disk"));
    await useStartScheduleStore.getState().update({ mode: "daily" });
    expect(useStartScheduleStore.getState().error).toBe("schedule.error.save");
  });

  it("startNow asks Rust for that job", async () => {
    ipcMock.downloadStartNow.mockResolvedValue(true);
    await useStartScheduleStore.getState().startNow("job-1");
    expect(ipcMock.downloadStartNow).toHaveBeenCalledWith({ id: "job-1" });
  });

  it("sync follows the gate and schedule events", async () => {
    ipcMock.startScheduleGet.mockResolvedValue(DEFAULT_SCHEDULE);
    ipcMock.downloadGateGet.mockResolvedValue({ open: true, opensAtMs: null, startNow: [], schedulePaused: [] });
    startScheduleSync();
    await vi.waitFor(() => expect(useStartScheduleStore.getState().loaded).toBe(true));
    handlers.gate[0](closedGate);
    expect(useStartScheduleStore.getState().gate).toEqual(closedGate);
    handlers.changed[0](daily);
    expect(useStartScheduleStore.getState().schedule).toEqual(daily);
  });
});
