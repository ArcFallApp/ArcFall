// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translations } from "../../i18n/translations";
import type { FollowChannel, FollowState, VideoRow } from "../../features/follow/types";

const ipcMock = vi.hoisted(() => ({
  selectOutput: vi.fn(async (): Promise<string | null> => "D:\\Başka"),
  follow: {
    state: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    decide: vi.fn(async () => null),
    viewed: vi.fn(async () => null),
    pause: vi.fn(async () => null),
    resume: vi.fn(async () => null),
    retry: vi.fn(async () => null),
    remove: vi.fn(async () => null),
    set: vi.fn(async () => null)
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

const downloads = vi.hoisted(() => ({ items: [{ id: "job-7", percent: 42 }] }));
vi.mock("../../store/useDownloads", () => ({
  useDownloads: (sel: (s: unknown) => unknown) => sel(downloads)
}));

const { useFollow } = await import("../../features/follow/followStore");
const { ChannelPage } = await import("./ChannelPage");
const { PendingPrompt } = await import("./PendingPrompt");

const row = (id: string, state: VideoRow["state"], over: Partial<VideoRow> = {}): VideoRow => ({
  id,
  url: `https://www.youtube.com/watch?v=${id}`,
  title: `Video ${id}`,
  thumb: null,
  published: null,
  state,
  jobId: null,
  ...over
});

const channel = (over: Partial<FollowChannel> = {}): FollowChannel => ({
  key: "k1",
  url: "https://www.youtube.com/@bilim",
  site: "youtube",
  ytChannelId: "UCa",
  name: "Bilim Günlüğü",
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

const setState = (channels: FollowChannel[]) =>
  useFollow.setState({ state: { version: 1, interval: "h1", trayHintShown: true, channels } as FollowState });

const page = (key = "k1") => render(<ChannelPage selectedKey={key} onSelect={() => {}} onBack={() => {}} />);
const videoList = () => screen.getByRole("list", { name: "Bilim Günlüğü" });

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe("ChannelPage", () => {
  it("lists the channels on the left and the chosen channel's videos on the right, each with its state", () => {
    setState([
      channel({
        videos: [
          row("a", "done"),
          row("b", "downloading", { jobId: "job-7" }),
          row("c", "queued"),
          row("d", "beforeAdd"),
          row("e", "liveWaiting"),
          row("f", "pausedWindow"),
          row("g", { error: "interrupted" })
        ]
      }),
      channel({ key: "k2", name: "Mutfak Notları" })
    ]);
    page();
    expect(screen.getByRole("button", { name: /Mutfak Notları/ })).toBeTruthy();
    const list = within(videoList());
    expect(list.getByText("İndi")).toBeTruthy();
    expect(list.getByText("İniyor %42")).toBeTruthy();
    expect(list.getByText("Sırada")).toBeTruthy();
    expect(list.getByText("Eklemeden önce")).toBeTruthy();
    expect(list.getByText("Canlı — bitince inecek")).toBeTruthy();
    expect(list.getByText("Duraklatılmışken çıktı")).toBeTruthy();
    expect(list.getByText("Yarıda kaldı")).toBeTruthy();
  });

  it("a video that came out while paused, or failed, can be downloaded from its row", () => {
    setState([channel({ videos: [row("f", "pausedWindow"), row("g", { error: "boom" })] })]);
    page();
    fireEvent.click(within(videoList()).getByRole("button", { name: "İndir" }));
    expect(ipcMock.follow.retry).toHaveBeenCalledWith({ key: "k1", videoId: "f" });
    fireEvent.click(within(videoList()).getByRole("button", { name: "Yeniden dene" }));
    expect(ipcMock.follow.retry).toHaveBeenCalledWith({ key: "k1", videoId: "g" });
  });

  it("opening a channel with new videos tells Rust it was seen", () => {
    setState([channel({ unseenBadge: 2 })]);
    page();
    expect(ipcMock.follow.viewed).toHaveBeenCalledWith({ key: "k1" });
  });

  it("the pause menu sends the chosen length", () => {
    setState([channel()]);
    page();
    fireEvent.click(screen.getByRole("button", { name: /Duraklat/ }));
    fireEvent.click(screen.getByRole("button", { name: "1 hafta" }));
    expect(ipcMock.follow.pause).toHaveBeenCalledWith({ key: "k1", choice: { days: 7 } });
    fireEvent.click(screen.getByRole("button", { name: /Duraklat/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ben açana kadar" }));
    expect(ipcMock.follow.pause).toHaveBeenCalledWith({ key: "k1", choice: "untilResumed" });
  });

  it("a paused channel resumes with its play button", () => {
    setState([channel({ paused: { since: 1, until: null } })]);
    page();
    fireEvent.click(screen.getByRole("button", { name: /Devam et/ }));
    expect(ipcMock.follow.resume).toHaveBeenCalledWith({ key: "k1" });
  });

  it("the profile can be changed in place", () => {
    setState([channel()]);
    page();
    fireEvent.click(screen.getByRole("button", { name: /^Default/ }));
    fireEvent.click(screen.getByRole("button", { name: "En iyi ses" }));
    expect(ipcMock.follow.set).toHaveBeenCalledWith({ key: "k1", patch: { profileId: "audio" } });
  });

  it("the ⋯ menu turns Shorts on and changes the folder", async () => {
    setState([channel()]);
    page();
    fireEvent.click(screen.getByRole("button", { name: "Diğer" }));
    fireEvent.click(screen.getByRole("button", { name: "Shorts" }));
    expect(ipcMock.follow.set).toHaveBeenCalledWith({ key: "k1", patch: { shorts: true } });
    fireEvent.click(screen.getByRole("button", { name: "Diğer" }));
    fireEvent.click(screen.getByRole("button", { name: "İndirme klasörünün kendisi" }));
    expect(ipcMock.follow.set).toHaveBeenCalledWith({ key: "k1", patch: { folder: "downloadFolder" } });
  });

  it("shows a video picture only from an https address", () => {
    setState([channel({ avatar: "data:image/png;base64,AA", videos: [row("a", "done", { thumb: "http://x/a.jpg" })] })]);
    const { container } = page();
    expect(container.querySelectorAll("img").length).toBe(0);
  });

  it("a folder change Rust refuses shows why on the channel page", async () => {
    ipcMock.follow.set.mockRejectedValueOnce("path_not_from_dialog_selection");
    setState([channel()]);
    page();
    fireEvent.click(screen.getByRole("button", { name: "Diğer" }));
    fireEvent.click(screen.getByRole("button", { name: "Başka klasör seç…" }));
    expect((await screen.findByRole("alert")).textContent).toContain(tr["settings.errors.folderNotPicked"]);
  });

  it("unfollowing asks first", async () => {
    setState([channel()]);
    page();
    fireEvent.click(screen.getByRole("button", { name: "Diğer" }));
    fireEvent.click(screen.getByRole("button", { name: "Takipten çık" }));
    expect(ipcMock.follow.remove).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/İnen dosyalar yerinde kalır/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Takipten çık" }));
    expect(ipcMock.follow.remove).toHaveBeenCalledWith({ key: "k1" });
  });
});

describe("PendingPrompt", () => {
  it("asks when videos start waiting while the window is open, and passes the answer on", () => {
    setState([channel()]);
    render(<PendingPrompt />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => setState([channel({ videos: [row("p1", "pendingDecision"), row("p2", "pendingDecision")] })]));
    expect(screen.getByText("Bilim Günlüğü duraklatılmışken 2 yeni video çıktı. İndirilsin mi?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "İndir" }));
    expect(ipcMock.follow.decide).toHaveBeenCalledWith({ key: "k1", download: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Skip passes the answer on too", () => {
    setState([channel()]);
    render(<PendingPrompt />);
    act(() => setState([channel({ videos: [row("p1", "pendingDecision")] })]));
    fireEvent.click(screen.getByRole("button", { name: "Atla" }));
    expect(ipcMock.follow.decide).toHaveBeenCalledWith({ key: "k1", download: false });
  });

  it("does not pop up for videos that were already waiting when the app opened (the card asks)", () => {
    useFollow.setState({ state: null });
    render(<PendingPrompt />);
    act(() => setState([channel({ videos: [row("p1", "pendingDecision")] })]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
