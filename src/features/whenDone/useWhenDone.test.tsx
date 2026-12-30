// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted(() => ({} as Record<string, (p: any) => void>));
const ipcMock = vi.hoisted(() => ({
  whenDoneStart: vi.fn(async () => true),
  whenDoneCancel: vi.fn(async () => true),
  whenDoneNow: vi.fn(async () => true),
  onWhenDoneTick: (h: (p: any) => void) => ((listeners.tick = h), () => {}),
  onWhenDoneResult: (h: (p: any) => void) => ((listeners.result = h), () => {}),
  onWhenDoneExpired: (h: () => void) => ((listeners.expired = h), () => {})
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useWhenDone } = await import("./useWhenDone");
const { useWhenDoneStore } = await import("./useWhenDoneStore");
const { useStartScheduleStore } = await import("../startSchedule/useStartScheduleStore");
const { isRunning } = await import("./useWhenDone");

const t = (key: string) => key;
const item = (status: string) => ({ id: status, status }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  useWhenDoneStore.getState().finished();
});
afterEach(cleanup);

describe("useWhenDone", () => {
  it("arms the countdown when the running queue finishes, and shows the ticks", () => {
    const push = vi.fn();
    const { rerender } = renderHook(({ items }) => useWhenDone({ items, pushNotification: push, t }), {
      initialProps: { items: [item("downloading")] }
    });
    useWhenDoneStore.getState().setAction("sleep", true);
    rerender({ items: [item("completed")] });
    expect(ipcMock.whenDoneStart).toHaveBeenCalledWith({ action: "sleep" });
    listeners.tick({ remaining: 59 });
    expect(useWhenDoneStore.getState().remaining).toBe(59);
  });

  it("a failed action says so and turns the choice off", () => {
    const push = vi.fn();
    renderHook(() => useWhenDone({ items: [], pushNotification: push, t }));
    useWhenDoneStore.setState({ choice: "shutdown", counting: true, remaining: 3 });
    listeners.result({ action: "shutdown", ok: false });
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.whenDone.failed", type: "error" }));
    // The user is away when the queue ends: the notice waits for them instead of fading in 2 s.
    expect(push.mock.calls[0][0].durationMs).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
    expect(useWhenDoneStore.getState().choice).toBe("none");
  });

  it.each([
    ["refuses", () => ipcMock.whenDoneStart.mockResolvedValueOnce(false)],
    ["fails", () => ipcMock.whenDoneStart.mockRejectedValueOnce(new Error("ipc"))]
  ])("when Rust %s to start the countdown, it says so and turns the choice off", async (_, arrange) => {
    arrange();
    const push = vi.fn();
    const { rerender } = renderHook(({ items }) => useWhenDone({ items, pushNotification: push, t }), {
      initialProps: { items: [item("downloading")] }
    });
    useWhenDoneStore.getState().setAction("shutdown", true);
    push.mockClear();
    rerender({ items: [item("completed")] });
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.whenDone.failed", type: "error" }))
    );
    expect(useWhenDoneStore.getState()).toMatchObject({ choice: "none", counting: false, remaining: null });
  });

  it("a successful sleep turns the choice off quietly", () => {
    const push = vi.fn();
    renderHook(() => useWhenDone({ items: [], pushNotification: push, t }));
    useWhenDoneStore.setState({ choice: "sleep", counting: true, remaining: 1 });
    listeners.result({ action: "sleep", ok: true });
    expect(push).not.toHaveBeenCalled();
    expect(useWhenDoneStore.getState()).toMatchObject({ choice: "none", remaining: null });
  });

  it("a timer that ran out during sleep turns off and says so until closed", () => {
    const push = vi.fn();
    renderHook(() => useWhenDone({ items: [], pushNotification: push, t }));
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 30 }, deadlineMs: 5 });
    listeners.expired({});
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ id: "when-done-expired", message: "notification.messages.whenDone.expired", type: "warning" })
    );
    expect(push.mock.calls[0][0].durationMs).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
    expect(useWhenDoneStore.getState()).toMatchObject({ choice: "none", deadlineMs: null });
  });
});

describe("isRunning and the start schedule", () => {
  const open = { open: true, opensAtMs: null, startNow: [], schedulePaused: [] };
  const closed = { ...open, open: false, opensAtMs: 1 };
  afterEach(() => useStartScheduleStore.setState({ gate: open }));

  it("an open gate: a queued item runs", () => {
    expect(isRunning([{ id: "a", status: "queued" }], open)).toBe(true);
  });

  it("a closed gate: items only waiting for it do not run, a started-now one does", () => {
    expect(isRunning([{ id: "a", status: "queued" }], closed)).toBe(false);
    expect(isRunning([{ id: "a", status: "queued" }], { ...closed, startNow: ["a"] })).toBe(true);
    expect(isRunning([{ id: "a", status: "downloading" }], closed)).toBe(true);
  });

  it("the hook: once only waiting items are left, the when-done countdown starts", () => {
    const push = vi.fn();
    const { rerender } = renderHook(({ items }) => useWhenDone({ items, pushNotification: push, t }), {
      initialProps: { items: [item("downloading"), { id: "w", status: "queued" } as any] }
    });
    useWhenDoneStore.setState({ when: { kind: "queue" } });
    useWhenDoneStore.getState().setAction("sleep", true);
    act(() => useStartScheduleStore.setState({ gate: closed }));
    rerender({ items: [item("completed"), { id: "w", status: "queued" } as any] });
    expect(ipcMock.whenDoneStart).toHaveBeenCalledWith({ action: "sleep" });
  });

  it("a closed gate: a link still being read is not a running download", () => {
    expect(isRunning([{ id: "a", status: "metadata" }], closed)).toBe(false);
    expect(isRunning([{ id: "a", status: "pending" }], closed)).toBe(false);
    expect(isRunning([{ id: "a", status: "started" }], closed)).toBe(false);
    expect(isRunning([{ id: "a", status: "metadata" }], open)).toBe(true);
  });

  it("the hook: a link added outside the window never starts the countdown", () => {
    const push = vi.fn();
    act(() => useStartScheduleStore.setState({ gate: closed }));
    const { rerender } = renderHook(({ items }) => useWhenDone({ items, pushNotification: push, t }), {
      initialProps: { items: [] as any[] }
    });
    useWhenDoneStore.setState({ when: { kind: "queue" } });
    useWhenDoneStore.getState().setAction("sleep", false);
    rerender({ items: [{ id: "w", status: "metadata" }] });
    rerender({ items: [{ id: "w", status: "queued" }] });
    expect(ipcMock.whenDoneStart).not.toHaveBeenCalled();
  });
});
