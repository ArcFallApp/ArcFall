// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translations } from "../../i18n/translations";
import type { FollowChannel, FollowState } from "../../features/follow/types";

const ipcMock = vi.hoisted(() => ({
  follow: {
    state: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    followedKey: vi.fn(async (): Promise<string | null> => null)
  }
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const tr = translations.turkish as Record<string, string>;
vi.mock("../../hooks/useI18n", () => ({
  useI18n: () => ({ t: (key: string) => tr[key] ?? key, lang: "turkish" })
}));

const { useFollow } = await import("../../features/follow/followStore");
const { FollowPill, FollowDot } = await import("./FollowPill");

const CHANNEL = "https://www.youtube.com/@bilimgunlugu";
const channel = (over: Partial<FollowChannel> = {}): FollowChannel => ({
  key: "youtube_ucb",
  url: "https://www.youtube.com/@BilimGunlugu/videos",
  site: "youtube",
  ytChannelId: "UCb",
  name: "Bilim Günlüğü",
  avatar: null,
  profileId: "default",
  folder: "channelSubfolder",
  shorts: false,
  liveRecordings: false,
  paused: null,
  addedAt: 1,
  lastCheck: 1,
  lastError: null,
  unseenBadge: 0,
  videos: [],
  ...over
});
const setState = (channels: FollowChannel[]) =>
  useFollow.setState({ state: { version: 1, interval: "h1", trayHintShown: true, channels } as FollowState, hasNews: false });

/** Lets the cached look-up answer. */
const settle = () => act(async () => {});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  setState([]);
  useFollow.setState({ addUrl: null, openKey: null });
});

describe("FollowPill", () => {
  it("is offered on a channel link and opens the add window with the link", async () => {
    render(<FollowPill url={CHANNEL} onOpenFollow={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Kanalı takip et" }));
    expect(useFollow.getState().addUrl).toBe(CHANNEL);
  });

  it("is not offered on a video link", async () => {
    render(<FollowPill url="https://www.youtube.com/watch?v=abc" onOpenFollow={() => {}} />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
    expect(ipcMock.follow.followedKey).not.toHaveBeenCalled();
  });

  it("a followed channel shows '✓ Following', which opens that channel's page", async () => {
    ipcMock.follow.followedKey.mockResolvedValue("youtube_ucb");
    setState([channel()]);
    const onOpenFollow = vi.fn();
    render(<FollowPill url={CHANNEL} onOpenFollow={onOpenFollow} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "✓ Takipte" }));
    expect(onOpenFollow).toHaveBeenCalledTimes(1);
    expect(useFollow.getState().openKey).toBe("youtube_ucb");
  });

  it("another address of a followed channel opens the channel Rust names", async () => {
    ipcMock.follow.followedKey.mockResolvedValue("youtube_ucb");
    setState([channel()]);
    render(<FollowPill url="https://www.youtube.com/channel/UCb" onOpenFollow={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "✓ Takipte" }));
    expect(useFollow.getState().openKey).toBe("youtube_ucb");
  });

  it("keeps its pill while it asks again after a follow state change (no flicker)", async () => {
    ipcMock.follow.followedKey.mockResolvedValue("youtube_ucb");
    setState([channel()]);
    render(<FollowPill url={CHANNEL + "/streams"} onOpenFollow={() => {}} />);
    await settle();
    expect(screen.getByRole("button", { name: "✓ Takipte" })).toBeTruthy();
    ipcMock.follow.followedKey.mockImplementation(() => new Promise<string | null>(() => {}));
    act(() => setState([channel()]));
    await settle();
    expect(screen.getByRole("button", { name: "✓ Takipte" })).toBeTruthy();
    ipcMock.follow.followedKey.mockImplementation(async () => null);
  });

  it("asks Rust once per link, and again after the follow state changes", async () => {
    const { rerender } = render(<FollowPill url={CHANNEL + "/videos"} onOpenFollow={() => {}} />);
    await settle();
    rerender(<FollowPill url={CHANNEL + "/videos"} onOpenFollow={() => {}} />);
    cleanup();
    render(<FollowPill url={CHANNEL + "/videos"} onOpenFollow={() => {}} />);
    await settle();
    expect(ipcMock.follow.followedKey).toHaveBeenCalledTimes(1);
    act(() => setState([channel()]));
    await settle();
    expect(ipcMock.follow.followedKey).toHaveBeenCalledTimes(2);
  });
});

describe("FollowDot", () => {
  it("shows only while something waits on the follow page", () => {
    const { container, rerender } = render(<FollowDot />);
    expect(container.innerHTML).toBe("");
    act(() => useFollow.setState({ hasNews: true }));
    rerender(<FollowDot />);
    expect(container.querySelector("[data-follow-dot]")).not.toBeNull();
  });
});
