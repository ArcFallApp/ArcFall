// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translations } from "../../i18n/translations";
import type { FollowChannel, FollowState, VideoRow } from "../../features/follow/types";

const ipcMock = vi.hoisted(() => ({
  follow: {
    state: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    decide: vi.fn(async () => null),
    checkNow: vi.fn(async () => null),
    interval: vi.fn(async () => null)
  }
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const tr = translations.turkish as Record<string, string>;
vi.mock("../../hooks/useI18n", () => ({
  useI18n: () => ({ t: (key: string) => tr[key] ?? key, lang: "turkish" })
}));

const settings = vi.hoisted(() => ({
  view: {
    activeProfileId: "default",
    profiles: [
      { id: "default", name: "Default", settings: { outputDir: "C:\\indir" } },
      { id: "audio", name: "En iyi ses", settings: { outputDir: "C:\\ses" } }
    ],
    app: { closeToTray: false }
  }
}));
vi.mock("../../features/settings/useSettingsStore", () => ({
  useSettingsStore: Object.assign((sel: (s: unknown) => unknown) => sel(settings), { getState: () => settings }),
  selectApp: (s: typeof settings) => s.view.app,
  selectActiveProfile: (s: typeof settings) => s.view.profiles[0]
}));

const { useFollow } = await import("../../features/follow/followStore");
const { FollowView, sortChannels } = await import("./FollowView");

const row = (id: string, state: VideoRow["state"], title: string | null = null): VideoRow => ({
  id,
  url: `https://www.youtube.com/watch?v=${id}`,
  title,
  thumb: null,
  published: null,
  state,
  jobId: null
});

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
  lastCheck: 100,
  lastError: null,
  unseenBadge: 0,
  videos: [],
  ...over
});

const setState = (channels: FollowChannel[], over: Partial<FollowState> = {}) =>
  useFollow.setState({ state: { version: 1, interval: "h1", trayHintShown: false, channels, ...over } });

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
});

describe("sortChannels", () => {
  it("puts channels with something new on top and keeps the rest in their order", () => {
    const sorted = sortChannels([
      channel({ key: "a" }),
      channel({ key: "b", unseenBadge: 2 }),
      channel({ key: "c" }),
      channel({ key: "d", videos: [row("x", "pendingDecision")] })
    ]);
    expect(sorted.map(c => c.key)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("FollowView", () => {
  it("shows the title, the add tile and one card per channel, newest news first", () => {
    setState([channel({ key: "a", name: "Mutfak Notları" }), channel({ key: "b", name: "Bilim Günlüğü", unseenBadge: 2 })]);
    render(<FollowView />);
    expect(screen.getByText("Kanal takibi")).toBeTruthy();
    expect(screen.getByText("Kanal ekle")).toBeTruthy();
    const names = screen.getAllByTestId("follow-card").map(card => within(card).getByRole("heading").textContent);
    expect(names).toEqual(["Bilim Günlüğü", "Mutfak Notları"]);
  });

  it("shows only https pictures from the site", () => {
    setState([
      channel({ key: "a", avatar: "javascript:alert(1)", videos: [{ ...row("v", "done"), thumb: "file:///C:/x.jpg" }] }),
      channel({ key: "b", avatar: "https://yt3.ggpht.com/a.jpg", videos: [{ ...row("w", "done"), thumb: "https://i.ytimg.com/w.jpg" }] })
    ]);
    const { container } = render(<FollowView />);
    const sources = [...container.querySelectorAll("img")].map(img => img.getAttribute("src"));
    expect(sources.sort()).toEqual(["https://i.ytimg.com/w.jpg", "https://yt3.ggpht.com/a.jpg"]);
  });

  it("marks a channel with new videos with an 'N new' tag", () => {
    setState([channel({ unseenBadge: 3 })]);
    render(<FollowView />);
    expect(screen.getByText("3 yeni")).toBeTruthy();
  });

  it("shows the profile, the last video and the paused days left", () => {
    const now = Math.floor(Date.now() / 1000);
    setState([
      channel({
        profileId: "audio",
        paused: { since: now, until: now + 4 * 86400 - 60 },
        videos: [row("v2", "done", "Fırında kestane"), row("v1", "done", "Eski")]
      })
    ]);
    render(<FollowView />);
    expect(screen.getByText("En iyi ses")).toBeTruthy();
    expect(screen.getByText("Fırında kestane")).toBeTruthy();
    expect(screen.getByText("Duraklatıldı · 4 gün kaldı")).toBeTruthy();
  });

  it("words the channel's last error", () => {
    setState([channel({ lastError: "blocked" })]);
    render(<FollowView />);
    expect(screen.getByText("YouTube geçici olarak engelledi")).toBeTruthy();
  });

  it("asks about the videos that came out while paused and passes the answer on", () => {
    setState([channel({ key: "k1", videos: [row("p1", "pendingDecision"), row("p2", "pendingDecision"), row("d", "done")] })]);
    render(<FollowView />);
    expect(screen.getByText("2 video bekliyor")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "İndir" }));
    expect(ipcMock.follow.decide).toHaveBeenCalledWith({ key: "k1", download: true });
    fireEvent.click(screen.getByRole("button", { name: "Atla" }));
    expect(ipcMock.follow.decide).toHaveBeenCalledWith({ key: "k1", download: false });
  });

  it("'Check now' asks Rust to look now", () => {
    setState([channel()]);
    render(<FollowView />);
    fireEvent.click(screen.getByRole("button", { name: /Şimdi bak/ }));
    expect(ipcMock.follow.checkNow).toHaveBeenCalledTimes(1);
  });

  it("the interval picker sends the chosen interval", () => {
    setState([channel()]);
    render(<FollowView />);
    fireEvent.click(screen.getByRole("button", { name: /Her 1 saatte/ }));
    fireEvent.click(screen.getByRole("button", { name: "Her 6 saatte" }));
    expect(ipcMock.follow.interval).toHaveBeenCalledWith({ interval: "h6" });
  });

  it("the add tile opens the add window empty", () => {
    setState([]);
    render(<FollowView />);
    fireEvent.click(screen.getByText("Kanal ekle"));
    expect(useFollow.getState().addUrl).toBe("");
  });
});

describe("FollowView → channel page", () => {
  it("a card opens the channel page and the arrow goes back to the grid", () => {
    setState([channel({ key: "a", name: "Mutfak Notları" })]);
    render(<FollowView />);
    fireEvent.click(screen.getByRole("heading", { name: "Mutfak Notları" }));
    expect(screen.queryAllByTestId("follow-card")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Tüm kanallar" }));
    expect(screen.getAllByTestId("follow-card")).toHaveLength(1);
  });
});
