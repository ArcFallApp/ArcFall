import { beforeEach, describe, expect, it, vi } from "vitest";

const appUpdateCheck = vi.fn();
const appUpdateInstall = vi.fn();
const appUpdateCancel = vi.fn(() => Promise.resolve(true));
let progressListener: ((p: unknown) => void) | null = null;
const unsubscribe = vi.fn();
vi.mock("../../lib/ipc", () => ({
  ipc: {
    appUpdateCheck: (p: unknown) => appUpdateCheck(p),
    appUpdateInstall: () => appUpdateInstall(),
    appUpdateCancel: () => appUpdateCancel(),
    onAppUpdateProgress: (l: (p: unknown) => void) => {
      progressListener = l;
      return unsubscribe;
    }
  }
}));

const { useAppUpdateStore } = await import("./useAppUpdateStore");
const initial = useAppUpdateStore.getState();
const info = { version: "1.0.1", current: "1.0.0", size: 22_440_000, notes: null };
const t = (k: string) => k;

describe("useAppUpdateStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    progressListener = null;
    useAppUpdateStore.setState(initial, true);
  });

  it("startup shows the window when an update is found", async () => {
    appUpdateCheck.mockResolvedValueOnce(info);
    await useAppUpdateStore.getState().runStartup();
    expect(appUpdateCheck).toHaveBeenCalledWith({});
    expect(useAppUpdateStore.getState().phase).toBe("ready");
    expect(useAppUpdateStore.getState().info).toEqual(info);
  });

  it("startup is silent on error", async () => {
    appUpdateCheck.mockRejectedValueOnce("network");
    await useAppUpdateStore.getState().runStartup();
    expect(useAppUpdateStore.getState().phase).toBe("idle");
  });

  it("startup runs once a session", async () => {
    appUpdateCheck.mockResolvedValue(null);
    await useAppUpdateStore.getState().runStartup();
    await useAppUpdateStore.getState().runStartup();
    expect(appUpdateCheck).toHaveBeenCalledTimes(1);
  });

  it("manual check with nothing new says so", async () => {
    appUpdateCheck.mockResolvedValueOnce(null);
    const notify = vi.fn();
    await useAppUpdateStore.getState().checkNow(notify, t);
    expect(appUpdateCheck).toHaveBeenCalledWith({ force: true });
    expect(notify).toHaveBeenCalledWith("appUpdate.upToDate", "success");
  });

  it("manual check failure shows an error toast", async () => {
    appUpdateCheck.mockRejectedValueOnce("network");
    const notify = vi.fn();
    await useAppUpdateStore.getState().checkNow(notify, t);
    expect(notify).toHaveBeenCalledWith("appUpdate.checkFailed", "error");
    expect(useAppUpdateStore.getState().phase).toBe("idle");
  });

  it("manual check that finds an update opens the window", async () => {
    appUpdateCheck.mockResolvedValueOnce(info);
    const notify = vi.fn();
    await useAppUpdateStore.getState().checkNow(notify, t);
    expect(notify).not.toHaveBeenCalled();
    expect(useAppUpdateStore.getState().phase).toBe("ready");
  });

  it("install follows the progress events", async () => {
    useAppUpdateStore.setState({ phase: "ready", info });
    let finish: () => void = () => {};
    appUpdateInstall.mockReturnValueOnce(new Promise<void>(r => (finish = r)));
    const done = useAppUpdateStore.getState().install();
    expect(useAppUpdateStore.getState().phase).toBe("installing");
    progressListener?.({ stage: "waiting", running: 2 });
    expect(useAppUpdateStore.getState().progress).toEqual({ stage: "waiting", running: 2 });
    finish();
    await done;
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("cancel returns to the ready window", async () => {
    useAppUpdateStore.setState({ phase: "ready", info });
    appUpdateInstall.mockRejectedValueOnce("cancelled");
    await useAppUpdateStore.getState().install();
    expect(useAppUpdateStore.getState().phase).toBe("ready");
    expect(useAppUpdateStore.getState().progress).toBeNull();
  });

  it("install failure sets failed with the code", async () => {
    useAppUpdateStore.setState({ phase: "ready", info });
    appUpdateInstall.mockRejectedValueOnce("badChecksum");
    await useAppUpdateStore.getState().install();
    expect(useAppUpdateStore.getState().phase).toBe("failed");
    expect(useAppUpdateStore.getState().error).toBe("badChecksum");
  });

  it("later closes the window", () => {
    useAppUpdateStore.setState({ phase: "ready", info });
    useAppUpdateStore.getState().later();
    expect(useAppUpdateStore.getState().phase).toBe("idle");
  });

  it("cancel asks Rust to stop", async () => {
    await useAppUpdateStore.getState().cancel();
    expect(appUpdateCancel).toHaveBeenCalled();
  });
});
