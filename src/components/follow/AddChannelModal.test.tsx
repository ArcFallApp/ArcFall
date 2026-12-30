// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translations } from "../../i18n/translations";
import type { FollowProbe, FollowState } from "../../features/follow/types";

const ipcMock = vi.hoisted(() => ({
  selectOutput: vi.fn(async (): Promise<string | null> => "D:\\Kanallar"),
  follow: {
    state: vi.fn(),
    onChanged: vi.fn(() => () => {}),
    probe: vi.fn(),
    add: vi.fn(async () => ({ key: "youtube_ucb" })),
    trayHintShown: vi.fn(async () => null)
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
  },
  updateApp: vi.fn(async () => true)
}));
vi.mock("../../features/settings/useSettingsStore", () => ({
  useSettingsStore: Object.assign((sel: (s: unknown) => unknown) => sel(settings), { getState: () => settings }),
  selectApp: (s: typeof settings) => s.view.app,
  selectActiveProfile: (s: typeof settings) => s.view.profiles.find(p => p.id === s.view.activeProfileId) ?? null
}));

const { useFollow } = await import("../../features/follow/followStore");
const { AddChannelModal } = await import("./AddChannelModal");

const URL_B = "https://www.youtube.com/@bilimgunlugu";
const probe = (over: Partial<FollowProbe> = {}): FollowProbe => ({
  info: { name: "Bilim Günlüğü", channelId: "UCb", site: "youtube", avatar: null, count: 812 },
  templateMakesFolder: false,
  followed: false,
  ...over
});
const followState = (over: Partial<FollowState> = {}): FollowState => ({ version: 1, interval: "h1", trayHintShown: false, channels: [], ...over });

/** Opens the window with `url` and lets the debounced look-up answer. */
async function openWith(url: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<AddChannelModal />);
  act(() => useFollow.getState().openAdd(url));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  vi.useRealTimers();
}

afterEach(() => {
  cleanup();
  act(() => useFollow.getState().closeAdd());
});
beforeEach(() => {
  vi.clearAllMocks();
  settings.view.app.closeToTray = false;
  useFollow.setState({ state: followState(), addUrl: null });
  ipcMock.follow.probe.mockResolvedValue(probe());
});

describe("AddChannelModal", () => {
  it("is not drawn until opened", () => {
    const { container } = render(<AddChannelModal />);
    expect(container.innerHTML).toBe("");
  });

  it("looks the link up with the active profile and shows the channel's name and video count", async () => {
    await openWith(URL_B);
    expect(ipcMock.follow.probe).toHaveBeenCalledWith({ url: URL_B, profileId: "default" });
    expect((await screen.findAllByText("Bilim Günlüğü")).length).toBeGreaterThan(0);
    expect(screen.getByText("812 video")).toBeTruthy();
  });

  it("follows with only new videos, no Shorts, no live recordings, a channel subfolder by default", async () => {
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    expect((screen.getByRole("radio", { name: /Yalnız bundan sonrakiler/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() =>
      expect(ipcMock.follow.add).toHaveBeenCalledWith({
        url: URL_B,
        profileId: "default",
        oldVideos: "onlyNew",
        shorts: false,
        liveRecordings: false,
        folder: "channelSubfolder"
      })
    );
  });

  it("the choices made reach the request", async () => {
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    fireEvent.click(screen.getByRole("radio", { name: /Son 5 video da insin/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Shorts/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Canlı yayın kayıtları/ }));
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() =>
      expect(ipcMock.follow.add).toHaveBeenCalledWith(expect.objectContaining({ oldVideos: "last5", shorts: true, liveRecordings: true }))
    );
  });

  it("when the profile's file name already makes a channel folder, the download folder itself is the default and a note says why", async () => {
    ipcMock.follow.probe.mockResolvedValue(probe({ templateMakesFolder: true }));
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    expect(screen.getByText("Profilin dosya adı zaten kanal klasörü açıyor")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() => expect(ipcMock.follow.add).toHaveBeenCalledWith(expect.objectContaining({ folder: "downloadFolder" })));
  });

  it("another folder comes from the folder dialog", async () => {
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    fireEvent.click(screen.getByRole("button", { name: /Değiştir/ }));
    fireEvent.click(screen.getByRole("button", { name: "Başka klasör seç…" }));
    await waitFor(() => expect(ipcMock.selectOutput).toHaveBeenCalled());
    expect(await screen.findByText("D:\\Kanallar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() => expect(ipcMock.follow.add).toHaveBeenCalledWith(expect.objectContaining({ folder: { custom: "D:\\Kanallar" } })));
  });

  it("on another site the Shorts and live boxes are off and cannot be ticked", async () => {
    ipcMock.follow.probe.mockResolvedValue(probe({ info: { name: "Twitch kanalı", channelId: null, site: "twitch", avatar: null, count: null } }));
    await openWith("https://www.twitch.tv/someone/videos");
    await screen.findAllByText("Twitch kanalı");
    expect((screen.getByRole("checkbox", { name: /Shorts/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: /Canlı yayın kayıtları/ }) as HTMLInputElement).disabled).toBe(true);
  });

  it("a channel already followed cannot be added again", async () => {
    ipcMock.follow.probe.mockResolvedValue(probe({ followed: true }));
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    expect((screen.getByRole("button", { name: /Takip et/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("✓ Takipte")).toBeTruthy();
  });

  it("after the first channel, offers to keep running in the tray once, and Yes turns the setting on", async () => {
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    const yes = await screen.findByRole("button", { name: "Evet" });
    expect(screen.getByText(/Pencereyi kapatınca tepside çalışsın mı\?/)).toBeTruthy();
    fireEvent.click(yes);
    await waitFor(() => expect(settings.updateApp).toHaveBeenCalledWith({ closeToTray: true }));
    expect(ipcMock.follow.trayHintShown).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();
  });

  it("does not offer the tray again once asked, nor when the window already goes to the tray", async () => {
    useFollow.setState({ state: followState({ trayHintShown: true }) });
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() => expect(ipcMock.follow.add).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();
    cleanup();

    useFollow.setState({ state: followState() });
    settings.view.app.closeToTray = true;
    await openWith(URL_B);
    await screen.findAllByText("Bilim Günlüğü");
    fireEvent.click(screen.getByRole("button", { name: /Takip et/ }));
    await waitFor(() => expect(ipcMock.follow.add).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();
  });
});
