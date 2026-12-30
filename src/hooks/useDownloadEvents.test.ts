// @vitest-environment jsdom
// The download:error handler, with the Rust events (ipc) mocked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const handlers = vi.hoisted(() => new Map<string, (data: any) => void>());
// Only the "restored cards" tests give the bridge a getDownloadMeta; elsewhere it is absent.
const metaBridge = vi.hoisted(() => ({ fn: undefined as undefined | ((p: { id: string }) => Promise<any>) }));
const yearStatsRecord = vi.hoisted(() => vi.fn(async (_p: { id: string; year: number }) => true));
const forgetDownload = vi.hoisted(() => vi.fn(async (_p: { id: string }) => true));
vi.mock("../lib/ipc", () => ({
  ipc: {
    onDownload: (name: string, fn: (data: any) => void) => {
      handlers.set(name, fn);
      return () => handlers.delete(name);
    },
    onNotify: () => () => {},
    yearStatsRecord,
    forgetDownload,
    get getDownloadMeta() {
      return metaBridge.fn;
    }
  }
}));

import { useDownloadEvents } from "./useDownloadEvents";
import { useDownloads } from "../store/useDownloads";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { useDecorMoments } from "../features/decor/useDecorMoments";
import { useMenuStore } from "../store/useMenu";

const HINT = "Use --cookies-from-browser or --cookies for the authentication.";
const AGE = `ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users. ${HINT}`;

const setup = (card: Record<string, unknown>, error = AGE) => {
  useDownloads.setState({ items: [{ id: "d1", url: "https://example.com/v", status: "downloading", ...card }] as any });
  const upsertItem = vi.fn();
  renderHook(() =>
    useDownloadEvents(
      { current: new Set<string>() },
      { upsertItem, removeItem: vi.fn(), pushNotification: vi.fn(), appendLog: vi.fn(), t: (key: string) => key }
    )
  );
  handlers.get("download:error")!({ id: "d1", error, title: "Clip" });
  return upsertItem.mock.calls.find(([next]) => next.status === "error")![0];
};

describe("download:error", () => {
  afterEach(() => {
    cleanup();
    handlers.clear();
  });

  it("a login wall on a card that sent no cookies offers the cookie retry", () => {
    const next = setup({});
    expect(next).toMatchObject({ id: "d1", status: "error", cookieRetry: true, componentIssue: undefined });
    expect(next.error).toBe("notification.messages.downloadError.loginRequired");
  });

  it("the card's own browser decides, not the profile on screen: a card that sent cookies gets no retry", () => {
    const next = setup({ cookiesBrowser: "firefox" });
    expect(next.cookieRetry).toBe(false);
  });

  it("a missing component wins: its message, and no cookie retry", () => {
    useDependencyStore.setState({ scan: null } as any);
    useDownloads.setState({ items: [] });
    const upsertItem = vi.fn();
    renderHook(() =>
      useDownloadEvents(
        { current: new Set<string>() },
        { upsertItem, removeItem: vi.fn(), pushNotification: vi.fn(), appendLog: vi.fn(), t: (key: string) => key }
      )
    );
    handlers.get("download:error")!({ id: "d2", error: "yt-dlp executable not found", title: "Clip" });
    const next = upsertItem.mock.calls.find(([n]) => n.status === "error")![0];
    expect(next.componentIssue).toBe("ytdlp");
    expect(next.cookieRetry).toBe(false);
  });

  it("a format error offers Pick a format; other errors do not", () => {
    useDependencyStore.setState({ scan: null } as any);
    expect(setup({}, "ERROR: [generic] x: Requested format is not available.").formatPick).toBe(true);
    handlers.clear();
    expect(setup({}).formatPick).toBe(false);
  });

  it("a failed trial never offers Pick a format (a trial takes no format choice)", () => {
    useDependencyStore.setState({ scan: null } as any);
    expect(setup({ dryRun: true }, "ERROR: [generic] x: Requested format is not available.").formatPick).toBe(false);
  });

  it("a failed trial without a message says the trial failed, and its error marks the card", () => {
    useDownloads.setState({ items: [] as any });
    const upsertItem = vi.fn();
    const pushNotification = vi.fn();
    renderHook(() =>
      useDownloadEvents(
        { current: new Set<string>() },
        { upsertItem, removeItem: vi.fn(), pushNotification, appendLog: vi.fn(), t: (key: string) => key }
      )
    );
    handlers.get("download:error")!({ id: "t1", error: "", dryRun: true });
    expect(pushNotification).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.trialFailed" }));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "t1", status: "error", dryRun: true }));
  });

  it("a status event that says trial marks the card", () => {
    useDownloads.setState({ items: [] as any });
    const upsertItem = vi.fn();
    renderHook(() =>
      useDownloadEvents(
        { current: new Set<string>() },
        { upsertItem, removeItem: vi.fn(), pushNotification: vi.fn(), appendLog: vi.fn(), t: (key: string) => key }
      )
    );
    handlers.get("download:status")!({ id: "t1", status: "metadata", dryRun: true });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "t1", dryRun: true }));
    handlers.get("download:status")!({ id: "t2", status: "metadata" });
    expect(upsertItem.mock.calls.find(([n]) => n.id === "t2")![0]).not.toHaveProperty("dryRun");
  });
});

describe("download:complete counts the year's downloads", () => {
  afterEach(() => {
    cleanup();
    handlers.clear();
    yearStatsRecord.mockReset();
    yearStatsRecord.mockImplementation(async () => true);
  });

  const mount = (ignored: string[] = []) => {
    useDownloads.setState({ items: [] as any });
    const upsertItem = vi.fn();
    renderHook(() =>
      useDownloadEvents(
        { current: new Set<string>(ignored) },
        { upsertItem, removeItem: vi.fn(), pushNotification: vi.fn(), appendLog: vi.fn(), t: (key: string) => key }
      )
    );
    return upsertItem;
  };

  it("a finished file is recorded once, with this year", () => {
    mount();
    handlers.get("download:complete")!({ id: "a", path: "C:/x.mp4" });
    expect(yearStatsRecord).toHaveBeenCalledTimes(1);
    expect(yearStatsRecord).toHaveBeenCalledWith({ id: "a", year: new Date().getFullYear() });
  });

  it("the complete event's tvWarn reaches the card only when true", () => {
    const upsertItem = mount();
    handlers.get("download:complete")!({ id: "a", path: "C:/x.mkv", tvWarn: true });
    handlers.get("download:complete")!({ id: "b", path: "C:/y.mp4" });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "a", tvWarn: true }));
    const b = upsertItem.mock.calls.find(c => c[0].id === "b")![0];
    expect(b.tvWarn).toBeUndefined();
  });

  it("an archive skip or a trial is not recorded", () => {
    mount();
    handlers.get("download:complete")!({ id: "a", skipped: "archive" });
    handlers.get("download:complete")!({ id: "b", skipped: "dryRun" });
    handlers.get("download:complete")!({ id: "c", path: "C:/x.mp4", dryRun: true });
    expect(yearStatsRecord).not.toHaveBeenCalled();
  });

  it("an ignored card is not recorded", () => {
    mount(["a"]);
    handlers.get("download:complete")!({ id: "a", path: "C:/x.mp4" });
    expect(yearStatsRecord).not.toHaveBeenCalled();
  });

  it("a counted download tells the year's summary to re-read; an uncounted one does not", async () => {
    const before = useDecorMoments.getState().yearStatsRev;
    mount();
    yearStatsRecord.mockImplementationOnce(async () => false);
    handlers.get("download:complete")!({ id: "a", path: "C:/x.mp4" });
    await Promise.resolve();
    await Promise.resolve();
    expect(useDecorMoments.getState().yearStatsRev).toBe(before);
    handlers.get("download:complete")!({ id: "b", path: "C:/y.mp4" });
    await Promise.resolve();
    await Promise.resolve();
    expect(useDecorMoments.getState().yearStatsRev).toBe(before + 1);
  });

  it("a failing record does not stop the card from completing", () => {
    yearStatsRecord.mockImplementation(() => {
      throw new Error("no bridge");
    });
    const upsertItem = mount();
    handlers.get("download:complete")!({ id: "a", path: "C:/x.mp4" });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "a", status: "completed" }));
  });
});

describe("restored cards", () => {
  const pushNotification = vi.fn();
  const restore = (cards: Record<string, unknown>[], meta: any, ignored: string[] = []) => {
    useDownloads.setState({ items: cards as any });
    const getDownloadMeta = vi.fn(async (_p: { id: string }) => meta);
    metaBridge.fn = getDownloadMeta;
    const upsertItem = vi.fn();
    renderHook(() =>
      useDownloadEvents(
        { current: new Set<string>(ignored) },
        { upsertItem, removeItem: vi.fn(), pushNotification, appendLog: vi.fn(), t: (key: string) => key }
      )
    );
    return { upsertItem, getDownloadMeta };
  };
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  afterEach(() => {
    cleanup();
    handlers.clear();
    metaBridge.fn = undefined;
    pushNotification.mockClear();
    useDownloads.setState({ items: [] });
  });

  it("a run that finished during the reload shows completed, with no notice", async () => {
    const { upsertItem } = restore(
      [{ id: "r1", url: "https://example.com/v", status: "downloading", percent: 40 }],
      { status: "completed", percent: 100, path: "C:/v.mp4" }
    );
    await settle();
    expect(upsertItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: "r1", status: "completed", percent: 100, localPath: "C:/v.mp4" })
    );
    expect(pushNotification).not.toHaveBeenCalled();
  });

  it("a run that failed during the reload shows its error the way download:error would", async () => {
    useDependencyStore.setState({ scan: null } as any);
    const { upsertItem } = restore(
      [{ id: "r2", url: "https://example.com/v", status: "queued" }],
      { status: "error", error: AGE }
    );
    await settle();
    const next = upsertItem.mock.calls.find(([n]) => n.status === "error")![0];
    expect(next).toMatchObject({
      id: "r2",
      status: "error",
      rawError: AGE,
      error: "notification.messages.downloadError.loginRequired",
      cookieRetry: true
    });
  });

  it("a run that finished during the reload does not keep its last speed", async () => {
    const { upsertItem } = restore(
      [{ id: "r6", url: "u", status: "downloading" }],
      { status: "completed", percent: 100, speed: "5.4 MB/s", eta: "00:01", path: "C:/v.mp3" }
    );
    await settle();
    const next = upsertItem.mock.calls[0][0];
    expect(next).not.toHaveProperty("speed");
    expect(next).not.toHaveProperty("eta");
  });

  it("a finished card is not asked", async () => {
    const { getDownloadMeta } = restore([{ id: "r3", url: "u", status: "completed" }], null);
    await settle();
    expect(getDownloadMeta).not.toHaveBeenCalled();
  });

  it("an ignored id is not asked", async () => {
    const { getDownloadMeta } = restore([{ id: "r4", url: "u", status: "downloading" }], null, ["r4"]);
    await settle();
    expect(getDownloadMeta).not.toHaveBeenCalled();
  });

  it("no meta from Rust leaves the card as it was", async () => {
    const { upsertItem, getDownloadMeta } = restore([{ id: "r5", url: "u", status: "downloading" }], null);
    await settle();
    expect(getDownloadMeta).toHaveBeenCalledWith({ id: "r5" });
    expect(upsertItem).not.toHaveBeenCalled();
  });

  it("the TV warning comes back with a run that finished", async () => {
    const { upsertItem } = restore(
      [{ id: "r7", url: "u", status: "downloading" }],
      { status: "completed", percent: 100, path: "C:/v.mp4", tvWarn: true }
    );
    await settle();
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "r7", tvWarn: true }));
  });
});

describe("restored cards, a moment later", () => {
  const pushNotification = vi.fn();
  // The real store, so the second look sees what the first one changed.
  const restore = (cards: Record<string, unknown>[], answer: (id: string, call: number) => any) => {
    useDownloads.setState({ items: cards as any, logs: {} });
    let calls = 0;
    const getDownloadMeta = vi.fn(async (p: { id: string }) => answer(p.id, ++calls));
    metaBridge.fn = getDownloadMeta;
    const upsertItem = vi.fn((next: any) => useDownloads.getState().upsertItem(next));
    const removeItem = vi.fn((id: string) => useDownloads.getState().removeItem(id));
    const ignored = { current: new Set<string>() };
    renderHook(() =>
      useDownloadEvents(ignored, { upsertItem, removeItem, pushNotification, appendLog: vi.fn(), t: (key: string) => key })
    );
    return { upsertItem, removeItem, getDownloadMeta, ignored };
  };
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  afterEach(() => {
    cleanup();
    handlers.clear();
    metaBridge.fn = undefined;
    vi.useRealTimers();
    yearStatsRecord.mockReset();
    yearStatsRecord.mockImplementation(async () => true);
    useMenuStore.setState({ autoClearCompleted: false } as any);
    useDownloads.setState({ items: [] });
  });

  it("a card still live is asked once more after the listeners are up (a finish in between is not lost)", async () => {
    vi.useFakeTimers();
    const { getDownloadMeta } = restore([{ id: "m1", url: "u", status: "downloading" }], (_id, call) =>
      call === 1 ? { status: "downloading", percent: 50 } : { status: "completed", percent: 100, path: "C:/v.mp4" }
    );
    await settle();
    expect(getDownloadMeta).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(getDownloadMeta).toHaveBeenCalledTimes(2);
    expect(useDownloads.getState().items[0]).toMatchObject({ status: "completed", localPath: "C:/v.mp4" });
  });

  it("a card the first answer finished is not asked again", async () => {
    vi.useFakeTimers();
    const { getDownloadMeta } = restore([{ id: "m2", url: "u", status: "downloading" }], () => ({
      status: "completed",
      percent: 100,
      path: "C:/v.mp4"
    }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(getDownloadMeta).toHaveBeenCalledTimes(1);
  });

  it("a run that finished during the reload is counted in the year, once", async () => {
    vi.useFakeTimers();
    restore([{ id: "m3", url: "u", status: "downloading" }], () => ({ status: "completed", percent: 100, path: "C:/v.mp4" }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(yearStatsRecord).toHaveBeenCalledTimes(1);
    expect(yearStatsRecord).toHaveBeenCalledWith({ id: "m3", year: new Date().getFullYear() });
  });

  it("a skipped run or a trial that finished during the reload is not counted", async () => {
    vi.useFakeTimers();
    restore(
      [
        { id: "m4", url: "u", status: "downloading" },
        { id: "m5", url: "u", status: "downloading", dryRun: true }
      ],
      id => (id === "m4" ? { status: "completed", skipped: "archive" } : { status: "completed" })
    );
    await vi.advanceTimersByTimeAsync(1500);
    expect(yearStatsRecord).not.toHaveBeenCalled();
  });

  it("auto-clear removes a card that finished during the reload, and one that had finished before", async () => {
    vi.useFakeTimers();
    useMenuStore.setState({ autoClearCompleted: true } as any);
    const { removeItem, ignored } = restore(
      [
        { id: "m6", url: "u", status: "downloading" },
        { id: "m7", url: "u", status: "completed" },
        { id: "m8", url: "u", status: "error" }
      ],
      () => ({ status: "completed", percent: 100, path: "C:/v.mp4" })
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(removeItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(removeItem.mock.calls.map(([id]) => id).sort()).toEqual(["m6", "m7"]);
    expect([...ignored.current].sort()).toEqual(["m6", "m7"]);
    expect(forgetDownload.mock.calls.map(([p]) => p.id).sort()).toEqual(["m6", "m7"]);
  });

  it("without auto-clear the finished cards stay", async () => {
    vi.useFakeTimers();
    const { removeItem } = restore([{ id: "m9", url: "u", status: "completed" }], () => null);
    await vi.advanceTimersByTimeAsync(10000);
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("a starting card Rust still does not know a moment later shows it could not start", async () => {
    vi.useFakeTimers();
    restore([{ id: "s1", url: "u", status: "metadata", percent: 100 }], () => null);
    await settle();
    expect(useDownloads.getState().items[0].status).toBe("metadata");
    await vi.advanceTimersByTimeAsync(1500);
    expect(useDownloads.getState().items[0]).toMatchObject({
      status: "error",
      error: "notification.messages.couldNotStartDownload"
    });
  });

  it("a starting card Rust knows by then goes on as Rust says", async () => {
    vi.useFakeTimers();
    restore([{ id: "s2", url: "u", status: "metadata" }], (_id, call) => (call === 1 ? null : { status: "queued" }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(useDownloads.getState().items[0].status).toBe("queued");
  });

  it("a live card without a Rust record stays as it was (only a starting card fails)", async () => {
    vi.useFakeTimers();
    restore([{ id: "s3", url: "u", status: "downloading" }], () => null);
    await vi.advanceTimersByTimeAsync(1500);
    expect(useDownloads.getState().items[0].status).toBe("downloading");
  });
});
