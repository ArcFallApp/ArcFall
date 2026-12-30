import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowState, FollowChannel } from "./types";

const listeners = vi.hoisted(() => [] as Array<() => void>);
const ipcMock = vi.hoisted(() => ({
  follow: {
    state: vi.fn(),
    onChanged: vi.fn((handler: () => void) => {
      listeners.push(handler);
      return () => listeners.splice(listeners.indexOf(handler), 1);
    })
  }
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useFollow, startFollowSync, hasNews } = await import("./followStore");

const channel = (over: Partial<FollowChannel> = {}): FollowChannel => ({
  key: "youtube_uca",
  url: "https://www.youtube.com/@a",
  site: "youtube",
  ytChannelId: "UCa",
  name: "A",
  avatar: null,
  profileId: "default",
  folder: "channelSubfolder",
  shorts: false,
  liveRecordings: false,
  paused: null,
  addedAt: 1,
  lastCheck: null,
  lastError: null,
  unseenBadge: 0,
  videos: [],
  ...over
});
const state = (channels: FollowChannel[]): FollowState => ({ version: 1, interval: "h1", trayHintShown: false, channels });

beforeEach(() => {
  vi.clearAllMocks();
  listeners.length = 0;
  useFollow.setState({ state: null, hasNews: false });
});

describe("hasNews", () => {
  it("is true for an unseen badge or a video waiting for a decision", () => {
    expect(hasNews(state([channel()]))).toBe(false);
    expect(hasNews(state([channel(), channel({ unseenBadge: 2 })]))).toBe(true);
    const waiting = channel({ videos: [{ id: "v", url: "u", title: null, thumb: null, published: null, state: "pendingDecision", jobId: null }] });
    expect(hasNews(state([waiting]))).toBe(true);
    const failed = channel({ videos: [{ id: "v", url: "u", title: null, thumb: null, published: null, state: { error: "x" }, jobId: null }] });
    expect(hasNews(state([failed]))).toBe(false);
    expect(hasNews(null)).toBe(false);
  });
});

describe("useFollow", () => {
  it("loads at start and again on follow:changed", async () => {
    ipcMock.follow.state.mockResolvedValueOnce(state([channel()]));
    ipcMock.follow.state.mockResolvedValueOnce(state([channel({ unseenBadge: 1 })]));
    const stop = startFollowSync();
    await vi.waitFor(() => expect(useFollow.getState().state?.channels).toHaveLength(1));
    expect(useFollow.getState().hasNews).toBe(false);
    listeners.forEach(l => l());
    await vi.waitFor(() => expect(useFollow.getState().hasNews).toBe(true));
    expect(ipcMock.follow.state).toHaveBeenCalledTimes(2);
    stop();
    expect(listeners).toHaveLength(0);
  });

  it("keeps the last state when a refresh fails", async () => {
    useFollow.setState({ state: state([channel()]), hasNews: false });
    ipcMock.follow.state.mockRejectedValueOnce(new Error("no"));
    await useFollow.getState().refresh();
    expect(useFollow.getState().state?.channels).toHaveLength(1);
  });
});
