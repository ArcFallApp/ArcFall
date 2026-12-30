import { beforeEach, describe, expect, it, vi } from "vitest";

const ipcMock = vi.hoisted(() => ({
  whenDoneStart: vi.fn(async () => true),
  whenDoneCancel: vi.fn(async () => true),
  whenDoneNow: vi.fn(async () => true),
  timerStart: vi.fn(async (): Promise<number | null> => 123),
  timerSetAction: vi.fn(async () => true)
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useWhenDoneStore } = await import("./useWhenDoneStore");
const store = () => useWhenDoneStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  store().finished();
  useWhenDoneStore.setState({ when: { kind: "queue" } });
});

const timed = (minutes: number) => ({ kind: "minutes" as const, minutes });
/** Sleep in 45 minutes, Rust answered with 123. */
const armTimed = async () => {
  store().setAction("sleep", false);
  store().setWhen(timed(45), false);
  await vi.waitFor(() => expect(store().deadlineMs).toBe(123));
  vi.clearAllMocks();
};

describe("useWhenDoneStore", () => {
  it("arms Rust's countdown once when the queue it saw running finishes", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().observe(false);
    expect(ipcMock.whenDoneStart).toHaveBeenCalledTimes(1);
    expect(ipcMock.whenDoneStart).toHaveBeenCalledWith({ action: "sleep" });
  });

  it("stops the countdown and keeps the choice when a download starts again", () => {
    store().setAction("shutdown", true);
    store().observe(false);
    store().tick(41);
    store().observe(true);
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store().choice).toBe("shutdown");
    expect(store().remaining).toBeNull();
  });

  it("the user's cancel turns the choice off", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().tick(30);
    store().userCancel();
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store().choice).toBe("none");
    expect(store().remaining).toBeNull();
  });

  it("choosing nothing during the countdown cancels it", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().setAction("none", false);
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store().counting).toBe(false);
  });

  it("ignores a late tick once the countdown is over", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().userCancel();
    store().tick(12);
    expect(store().remaining).toBeNull();
  });

  it("a countdown tick the window does not expect is cancelled in Rust, so nothing acts unwarned", () => {
    // Off (e.g. a reloaded page) while Rust still counts down: no warning would show.
    store().tick(42);
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ choice: "none", remaining: null, counting: false });
    // "Under way" (0) is past cancelling: left alone.
    vi.clearAllMocks();
    store().tick(0);
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
  });

  it("doNow asks Rust to act at once", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().doNow();
    expect(ipcMock.whenDoneNow).toHaveBeenCalledTimes(1);
  });

  it("once the action is under way, cancel, a new download and the menu no longer pretend to stop it", () => {
    store().setAction("shutdown", true);
    store().observe(false);
    store().tick(20);
    store().doNow();
    expect(store().remaining).toBe(0);
    store().userCancel();
    store().observe(true);
    store().setAction("none", true);
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ choice: "shutdown", remaining: 0 });
  });

  it("the end of Rust's countdown (tick 0) also means the action is under way", () => {
    store().setAction("sleep", true);
    store().observe(false);
    store().tick(0);
    store().userCancel();
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
    expect(store().choice).toBe("sleep");
  });

  it("if 'Do it now' cannot reach Rust, the window does not stay stuck on 'under way'", async () => {
    ipcMock.whenDoneNow.mockRejectedValueOnce(new Error("ipc"));
    store().setAction("sleep", true);
    store().observe(false);
    const before = store().failures;
    store().doNow();
    await vi.waitFor(() => expect(store().remaining).toBeNull());
    expect(store()).toMatchObject({ choice: "none", failures: before + 1 });
  });

  it("the first Sleep waits for the queue; nothing timed is asked of Rust", () => {
    store().setAction("sleep", false);
    expect(store().when).toEqual({ kind: "queue" });
    expect(ipcMock.timerStart).not.toHaveBeenCalled();
  });

  it("picking a length while off only remembers it", () => {
    store().setWhen(timed(45), false);
    expect(store().when).toEqual(timed(45));
    expect(store().choice).toBe("none");
    expect(ipcMock.timerStart).not.toHaveBeenCalled();
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
  });

  it("a length with an action set starts Rust's timer and keeps its end", async () => {
    store().setAction("sleep", false);
    store().setWhen(timed(45), false);
    expect(ipcMock.timerStart).toHaveBeenCalledWith({ action: "sleep", minutes: 45 });
    await vi.waitFor(() => expect(store().deadlineMs).toBe(123));
  });

  it("turning an action on with a remembered length starts the timer at once", () => {
    store().setWhen(timed(30), false);
    store().setAction("shutdown", false);
    expect(ipcMock.timerStart).toHaveBeenCalledWith({ action: "shutdown", minutes: 30 });
  });

  it("a late answer for an older pick is ignored", async () => {
    let first: (v: number) => void = () => {};
    ipcMock.timerStart.mockImplementationOnce(() => new Promise<number>(r => (first = r)));
    ipcMock.timerStart.mockImplementationOnce(async () => 222);
    store().setAction("sleep", false);
    store().setWhen(timed(15), false);
    store().setWhen(timed(30), false);
    await vi.waitFor(() => expect(store().deadlineMs).toBe(222));
    first(111);
    await Promise.resolve();
    await Promise.resolve();
    expect(store().deadlineMs).toBe(222);
  });

  it("Sleep <-> Shut down on a set timer keeps its end", async () => {
    await armTimed();
    store().setAction("shutdown", false);
    expect(ipcMock.timerSetAction).toHaveBeenCalledWith({ action: "shutdown" });
    expect(ipcMock.timerStart).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ choice: "shutdown", deadlineMs: 123 });
  });

  it("Sleep <-> Shut down that Rust refuses (its action already under way) puts the old one back", async () => {
    await armTimed();
    ipcMock.timerSetAction.mockResolvedValueOnce(false);
    store().setAction("shutdown", false);
    await vi.waitFor(() => expect(store().choice).toBe("sleep"));
  });

  it("a timed countdown takes Rust's ticks and is not stopped by a new download", async () => {
    await armTimed();
    store().tick(41);
    expect(store()).toMatchObject({ counting: true, remaining: 41 });
    store().observe(true);
    store().observe(false);
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
    expect(ipcMock.whenDoneStart).not.toHaveBeenCalled();
    expect(store().remaining).toBe(41);
  });

  it("Off cancels a set timer and keeps the length for next time", async () => {
    await armTimed();
    store().setAction("none", false);
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ choice: "none", deadlineMs: null, when: timed(45) });
  });

  it("switching a set timer to 'when downloads finish' cancels it and watches the queue", async () => {
    await armTimed();
    store().setWhen({ kind: "queue" }, true);
    expect(ipcMock.whenDoneCancel).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ deadlineMs: null, sawRunning: true, choice: "sleep" });
  });

  it.each([
    ["refuses", () => ipcMock.timerStart.mockResolvedValueOnce(null)],
    ["fails", () => ipcMock.timerStart.mockRejectedValueOnce(new Error("ipc"))]
  ])("when Rust %s the timer, the action turns off and a failure is counted", async (_, arrange) => {
    arrange();
    const before = store().failures;
    store().setAction("sleep", false);
    store().setWhen(timed(45), false);
    await vi.waitFor(() => expect(store().failures).toBe(before + 1));
    expect(store().choice).toBe("none");
  });

  it("picking 'when downloads finish' again during its countdown changes nothing", () => {
    store().setAction("sleep", true);
    store().observe(false);
    vi.clearAllMocks();
    store().setWhen({ kind: "queue" }, false);
    expect(store().counting).toBe(true);
    expect(store().choice).toBe("sleep");
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
  });

  it("expired() turns the timer off and keeps the length", async () => {
    await armTimed();
    store().tick(30);
    store().expired();
    expect(store()).toMatchObject({ choice: "none", remaining: null, deadlineMs: null, counting: false, when: timed(45) });
  });

  it("while the action is under way, the panel changes nothing", async () => {
    await armTimed();
    store().tick(0);
    store().setAction("none", false);
    store().setWhen(timed(15), false);
    expect(ipcMock.whenDoneCancel).not.toHaveBeenCalled();
    expect(ipcMock.timerStart).not.toHaveBeenCalled();
    expect(store()).toMatchObject({ choice: "sleep", remaining: 0, when: timed(45) });
  });
});
