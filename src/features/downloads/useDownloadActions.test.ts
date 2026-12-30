// @vitest-environment jsdom
// Restart of a card, with the Rust side (ipc) mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { DownloadItem } from "../../types";
import type { Profile } from "../../lib/ipc/types";
import { advancedProfileDefaults } from "../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({
  restartDownload: vi.fn(),
  restartWithBrowserCookies: vi.fn(),
  startDownload: vi.fn(),
  matchUrlRule: vi.fn(),
  pathExists: vi.fn(),
  restartWithFormat: vi.fn(),
  cancelDownload: vi.fn(),
  forgetDownload: vi.fn()
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));
vi.mock("../../lib/errorHandler", () => ({ reportError: (err: any) => String(err?.message ?? err) }));
const noteCookiesOn = vi.hoisted(() => vi.fn());
const loadSettings = vi.hoisted(() => vi.fn());
// `askFormatAlways` is the app setting "Ask for format: always" (read by useAskFormat).
const appSettings = vi.hoisted(() => ({ askFormatAlways: false, askPartsAlways: false }));
vi.mock("../settings/useSettingsStore", () => ({
  useSettingsStore: { getState: () => ({ noteCookiesOn, load: loadSettings, view: { app: appSettings } }) },
  selectApp: (s: any) => s.view?.app ?? null
}));

import { useDownloadActions } from "./useDownloadActions";
import { useDownloads } from "../../store/useDownloads";
import { useAskFormat } from "../askFormat/useAskFormat";
import { useDependencyStore } from "../dependencies/useDependencyStore";

const profile: Profile = {
  id: "music",
  name: "Music",
  settings: {
    outputDir: "C:/Music",
    fileName: [{ kind: "field", field: "title" }],
    audioOnly: false,
    quality: "1080p",
    audioFormat: "mp3",
    writeSubs: false,
    subLangs: "en",
    embedSubs: false,
    embedThumbnail: false,
    embedMetadata: true,
    ...advancedProfileDefaults
  }
};

const failedCard = { id: "card-1", url: "https://example.com/v", status: "error", title: "~" } as DownloadItem;

const setup = (barUrl = "") => {
  const upsertItem = vi.fn();
  const notify = vi.fn();
  const pushNotification = vi.fn();
  const setField = vi.fn();
  const { result } = renderHook(() =>
    useDownloadActions({
      state: { pathExists: true, url: barUrl, filterMenuNotify: false } as any,
      items: [failedCard],
      activeProfile: profile,
      outputDir: "C:/Music",
      metaThumb: null,
      metaDisplayTitle: "",
      t: (key: string) => key,
      pushNotification,
      upsertItem,
      removeItem: vi.fn(),
      ignoredIds: { current: new Set<string>() },
      openModal: vi.fn(),
      closeModal: vi.fn(),
      notify,
      setField
    })
  );
  return { result, upsertItem, notify, pushNotification, setField };
};

beforeEach(() => {
  // Another profile's folder is asked from Rust; it exists unless a test says otherwise.
  ipcMock.pathExists.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a removed card is forgotten in Rust", () => {
  const doneCard = { id: "done-1", url: "https://example.com/d", status: "completed", title: "D" } as DownloadItem;
  const liveCard = { id: "live-1", url: "https://example.com/l", status: "downloading", title: "L" } as DownloadItem;
  const render = (state: Record<string, unknown> = {}) => {
    const removeItem = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false, ...state } as any,
        items: [doneCard, liveCard, failedCard],
        activeProfile: profile,
        outputDir: "C:/Music",
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification: vi.fn(),
        upsertItem: vi.fn(),
        removeItem,
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify: vi.fn(),
        setField: vi.fn()
      })
    );
    return { result, removeItem };
  };
  const forgotten = () => ipcMock.forgetDownload.mock.calls.map(([p]: any[]) => p.id).sort();

  beforeEach(() => {
    ipcMock.forgetDownload.mockResolvedValue(true);
  });

  it("removing a finished card forgets it once", () => {
    const { result } = render();
    act(() => result.current.handleRemove("done-1"));
    expect(forgotten()).toEqual(["done-1"]);
  });

  it("a live card asks first and is not forgotten yet", () => {
    const { result } = render();
    act(() => result.current.handleRemove("live-1"));
    expect(ipcMock.forgetDownload).not.toHaveBeenCalled();
  });

  it("a confirmed removal forgets it after the cancel", async () => {
    ipcMock.cancelDownload.mockResolvedValue(true);
    const { result } = render({ confirmId: "live-1" });
    await act(() => result.current.confirmRemove());
    expect(forgotten()).toEqual(["live-1"]);
  });

  it("clearing finished cards forgets each of them once", () => {
    const { result } = render();
    act(() => result.current.handleClearFinished());
    expect(forgotten()).toEqual(["card-1", "done-1"]);
  });

  it("a refused forget stays silent", async () => {
    ipcMock.forgetDownload.mockRejectedValue(new Error("nope"));
    const { result, removeItem } = render();
    act(() => result.current.handleRemove("done-1"));
    await Promise.resolve();
    expect(removeItem).toHaveBeenCalledWith("done-1");
  });
});

describe("handleRestart", () => {
  it("restarts a download with its frozen settings when Rust has them", async () => {
    ipcMock.restartDownload.mockResolvedValue({ id: "card-1" });
    const { result, notify } = setup();
    await act(() => result.current.handleRestart(failedCard));
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("notification.messages.restartedDownload");
  });

  it("a restarted card loses its 'Retry with cookies' button until it fails again", async () => {
    ipcMock.restartDownload.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = setup();
    await act(() => result.current.handleRestart({ ...failedCard, cookieRetry: true } as DownloadItem));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", cookieRetry: false }));
  });

  it("a restarted card drops its old TV note", async () => {
    ipcMock.restartDownload.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = setup();
    await act(() => result.current.handleRestart({ ...failedCard, tvWarn: true } as DownloadItem));
    const last = upsertItem.mock.calls.at(-1)![0];
    expect("tvWarn" in last && last.tvWarn === undefined).toBe(true);
  });

  it("starts a card that never started (nothing frozen) again with the active profile", async () => {
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "card-1" });
    const { result, notify } = setup();
    await act(() => result.current.handleRestart(failedCard));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "card-1", url: "https://example.com/v", profileId: "music" });
    expect(notify).not.toHaveBeenCalledWith("notification.messages.restartedFailed", "error");
  });

  it("a second restart of the same card while the first is in flight does nothing", async () => {
    let answer!: (v: unknown) => void;
    ipcMock.restartDownload.mockReturnValue(new Promise(r => (answer = r)));
    const { result } = setup();
    await act(async () => {
      const both = [result.current.handleRestart(failedCard), result.current.handleRestart(failedCard)];
      answer({ id: "card-1" });
      await Promise.all(both);
    });
    expect(ipcMock.restartDownload).toHaveBeenCalledTimes(1);
  });

  it("reports a refused restart", async () => {
    ipcMock.restartDownload.mockRejectedValue(new Error("folder not allowed"));
    const { result, notify } = setup();
    await act(() => result.current.handleRestart(failedCard));
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("notification.messages.restartedFailed", "error");
  });
});

describe("startDownloadFromUrl", () => {
  it("a missing cookie file is shown in the interface language", async () => {
    ipcMock.startDownload.mockRejectedValue(new Error("The cookie file was not found: C:/u/cookies.txt"));
    const { result, upsertItem } = setup();
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "card-9"));
    expect(upsertItem).toHaveBeenLastCalledWith({
      id: "card-9",
      status: "error",
      error: "notification.messages.downloadError.cookieFileMissing",
      rawError: "The cookie file was not found: C:/u/cookies.txt",
      cookieRetry: false,
      formatPick: false
    });
  });
});

describe("the card records the cookies its run sends", () => {
  const withCookies = (on: boolean): Profile => ({
    ...profile,
    settings: { ...profile.settings, cookiesBrowser: "firefox", cookiesFromBrowser: on }
  });
  const cookieSetup = (active: Profile) => {
    const upsertItem = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Music",
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => (key === "settings.option.browser.firefox" ? "Firefox" : key),
        pushNotification: vi.fn(),
        upsertItem,
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify: vi.fn(),
        setField: vi.fn()
      })
    );
    return { result, upsertItem };
  };

  it("cookies on: the card carries the browser", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c1" });
    const { result, upsertItem } = cookieSetup(withCookies(true));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c1"));
    expect(upsertItem.mock.calls[0][0]).toMatchObject({ id: "c1", cookiesBrowser: "firefox", cookieRetry: false });
  });

  it("cookies off: a browser chosen but off is not recorded", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c2" });
    const { result, upsertItem } = cookieSetup(withCookies(false));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c2"));
    expect(upsertItem.mock.calls[0][0]).toHaveProperty("cookiesBrowser", undefined);
  });

  it("Rust's answer wins: 🍪 turned on a moment ago, the list in hand still says off", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c4", cookiesBrowser: "brave" });
    const { result, upsertItem } = cookieSetup(withCookies(false));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c4"));
    expect(upsertItem).toHaveBeenLastCalledWith({ id: "c4", cookiesBrowser: "brave" });
  });

  it("Rust's answer wins the other way too: no browser sent, none recorded", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c5", cookiesBrowser: null });
    const { result, upsertItem } = cookieSetup(withCookies(true));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c5"));
    expect(upsertItem).toHaveBeenLastCalledWith({ id: "c5", cookiesBrowser: undefined });
  });

  it("an error that beat Rust's answer is read again with the browser Rust sent", async () => {
    // The guess said no cookies; yt-dlp failed at a login wall before startDownload answered.
    const raw = "ERROR: [youtube] x: Sign in to confirm your age.";
    ipcMock.startDownload.mockImplementation(async ({ id }: { id: string }) => {
      useDownloads.setState({
        items: [{ id, url: "https://example.com/v", status: "error", error: "guess", rawError: raw, cookieRetry: true } as DownloadItem]
      });
      return { id, cookiesBrowser: "brave" };
    });
    const { result, upsertItem } = cookieSetup(withCookies(false));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c6"));
    // Brave was sent: a cookie failure, so no "Retry with cookies" and not the no-cookie wording.
    expect(upsertItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "c6", cookiesBrowser: "brave", cookieRetry: false })
    );
    const last = upsertItem.mock.calls.at(-1)![0];
    expect(last.error).not.toBe("guess");
    useDownloads.setState({ items: [] });
  });

  it("a start error reads with the run's browser", async () => {
    ipcMock.startDownload.mockRejectedValue(new Error("Failed to decrypt with DPAPI. See ..."));
    const { result, upsertItem } = cookieSetup(withCookies(true));
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "c3"));
    expect(upsertItem).toHaveBeenLastCalledWith({
      id: "c3",
      status: "error",
      error: "notification.messages.downloadError.cookiesDecrypt",
      rawError: "Failed to decrypt with DPAPI. See ...",
      cookieRetry: false,
      formatPick: false
    });
  });
});

describe("startDownloadFromUrl before the settings have loaded", () => {
  it("keeps the link and starts it once the active profile is there", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "x" });
    const upsertItem = vi.fn();
    const { result, rerender } = renderHook(
      ({ active }: { active: Profile | null }) =>
        useDownloadActions({
          state: { pathExists: true, url: "", filterMenuNotify: false } as any,
          items: [],
          activeProfile: active,
          outputDir: "C:/Music",
          metaThumb: null,
          metaDisplayTitle: "",
          t: (key: string) => key,
          pushNotification: vi.fn(),
          upsertItem,
          removeItem: vi.fn(),
          ignoredIds: { current: new Set<string>() },
          openModal: vi.fn(),
          closeModal: vi.fn(),
          notify: vi.fn(),
          setField: vi.fn()
        }),
      { initialProps: { active: null as Profile | null } }
    );
    await act(() => result.current.startDownloadFromUrl("https://example.com/early", "early-1"));
    expect(upsertItem).not.toHaveBeenCalled();
    rerender({ active: profile });
    await vi.waitFor(() => expect(ipcMock.startDownload).toHaveBeenCalledTimes(1));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "early-1", url: "https://example.com/early" }));
  });

  it("the same link clicked twice while waiting starts once", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "x" });
    const upsertItem = vi.fn();
    const { result, rerender } = renderHook(
      ({ active }: { active: Profile | null }) =>
        useDownloadActions({
          state: { pathExists: true, url: "", filterMenuNotify: false } as any,
          items: [],
          activeProfile: active,
          outputDir: "C:/Music",
          metaThumb: null,
          metaDisplayTitle: "",
          t: (key: string) => key,
          pushNotification: vi.fn(),
          upsertItem,
          removeItem: vi.fn(),
          ignoredIds: { current: new Set<string>() },
          openModal: vi.fn(),
          closeModal: vi.fn(),
          notify: vi.fn(),
          setField: vi.fn()
        }),
      { initialProps: { active: null as Profile | null } }
    );
    await act(() => result.current.startDownloadFromUrl("https://example.com/early"));
    await act(() => result.current.startDownloadFromUrl("https://example.com/early"));
    expect(upsertItem).not.toHaveBeenCalled();
    rerender({ active: profile });
    await vi.waitFor(() => expect(ipcMock.startDownload).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
  });
});

describe("startDownloadFromUrl with Smart Mode", () => {
  const active: Profile = { ...profile, id: "default", name: "Default", settings: { ...profile.settings, outputDir: "C:/Video" } };
  const musicProfile: Profile = { ...profile, id: "m", name: "Müzik", settings: { ...profile.settings, outputDir: null, audioOnly: true } };
  const match = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "m", profileName: "Müzik" };

  const smartSetup = ({ smartMode, url = "" }: { smartMode: boolean; url?: string }) => {
    const upsertItem = vi.fn();
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url, filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Video",
        defaultOutput: "C:/ArcFall",
        smartMode,
        profiles: [active, musicProfile],
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => (key === "smart.notify.using" ? "✨ Downloading with {name}" : key),
        pushNotification: vi.fn(),
        upsertItem,
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify,
        setField: vi.fn()
      })
    );
    return { result, upsertItem, notify };
  };

  it("matching_rule_profile_id_is_sent", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "c1" });
    const url = "https://soundcloud.com/a";
    const { result, upsertItem, notify } = smartSetup({ smartMode: true, url });
    await act(() => result.current.startDownloadFromUrl(url, "c1"));
    expect(ipcMock.matchUrlRule).toHaveBeenCalledWith({ url, ignoreSwitch: false });
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c1", url, profileId: "m" });
    // The card's first look and folder come from the rule's profile (no folder → the default one).
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", format: "mp3", outputDir: "C:/ArcFall" }));
    // The link was on screen with its chip: no extra notification.
    expect(notify).not.toHaveBeenCalled();
  });

  it("a link sent before its chip appeared says which profile it used", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "c6" });
    const url = "https://soundcloud.com/fast-enter";
    const { result, notify } = smartSetup({ smartMode: true, url });
    // The screen still showed the active profile (no chip yet).
    await act(() => result.current.startDownloadFromUrl(url, "c6", { shownProfileId: "default" }));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c6", url, profileId: "m" });
    expect(notify).toHaveBeenCalledWith("✨ Downloading with Müzik");
  });

  it("a stale chip for another profile is corrected by a notice", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "c7" });
    const url = "https://youtube.com/watch?v=x";
    const { result, notify } = smartSetup({ smartMode: true, url });
    await act(() => result.current.startDownloadFromUrl(url, "c7", { shownProfileId: "m" }));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c7", url, profileId: "default" });
    expect(notify).toHaveBeenCalledWith("✨ Downloading with Default");
  });

  it("no notice when the download uses the profile the screen showed", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "c8" });
    const url = "https://soundcloud.com/a";
    const { result, notify } = smartSetup({ smartMode: true, url });
    await act(() => result.current.startDownloadFromUrl(url, "c8", { shownProfileId: "m" }));
    expect(notify).not.toHaveBeenCalled();
  });

  it("submit_while_skipped_uses_active_profile", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c2" });
    const url = "https://soundcloud.com/a";
    const { result, upsertItem } = smartSetup({ smartMode: true, url });
    await act(() => result.current.startDownloadFromUrl(url, "c2", { skipRule: true }));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c2", url, profileId: "default" });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ outputDir: "C:/Video" }));
  });

  it("unseen_url_with_rule_notifies", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "c3" });
    const { result, notify } = smartSetup({ smartMode: true, url: "" });
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/from-clipboard", "c3"));
    expect(notify).toHaveBeenCalledWith("✨ Downloading with Müzik");
  });

  it("switch_off_sends_active_profile_without_ipc_call", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "c4" });
    const { result } = smartSetup({ smartMode: false });
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "c4"));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c4", url: "https://soundcloud.com/a", profileId: "default" });
  });

  it("a failed rule check still downloads with the active profile", async () => {
    ipcMock.matchUrlRule.mockRejectedValue(new Error("ipc down"));
    ipcMock.startDownload.mockResolvedValue({ id: "c5" });
    const { result } = smartSetup({ smartMode: true });
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "c5"));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "c5", url: "https://soundcloud.com/a", profileId: "default" });
  });
});

describe("a card keeps the profile its first try used", () => {
  const active: Profile = { ...profile, id: "default", name: "Default", settings: { ...profile.settings, outputDir: "C:/Video" } };
  const musicProfile: Profile = { ...profile, id: "m", name: "Müzik", settings: { ...profile.settings, outputDir: null, audioOnly: true } };
  const match = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "m", profileName: "Müzik" };

  const cardSetup = (card: DownloadItem, profiles: Profile[] = [active, musicProfile]) => {
    const upsertItem = vi.fn();
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false } as any,
        items: [card],
        activeProfile: active,
        outputDir: "C:/Video",
        defaultOutput: "C:/ArcFall",
        smartMode: true,
        profiles,
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification: vi.fn(),
        upsertItem,
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify,
        setField: vi.fn()
      })
    );
    return { result, upsertItem, notify };
  };

  it("the card records the profile its first try chose", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "k1" });
    const { result, upsertItem } = cardSetup({ ...failedCard, id: "k1" });
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "k1"));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "k1", profileId: "m" }));
  });

  it("restarting a never-started card reuses its profile without asking the rules again", async () => {
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "k2" });
    const card = { ...failedCard, id: "k2", url: "https://soundcloud.com/a", profileId: "m" } as DownloadItem;
    const { result, notify } = cardSetup(card);
    await act(() => result.current.handleRestart(card));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "k2", url: "https://soundcloud.com/a", profileId: "m" });
    expect(notify).not.toHaveBeenCalledWith("smart.notify.using");
  });

  it("a card whose profile was deleted restarts with the active profile, still without matching", async () => {
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "k3" });
    const card = { ...failedCard, id: "k3", url: "https://soundcloud.com/a", profileId: "gone" } as DownloadItem;
    const { result } = cardSetup(card);
    await act(() => result.current.handleRestart(card));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "k3", url: "https://soundcloud.com/a", profileId: "default" });
  });
});

describe("the waiting-for-settings queue keeps how the link was sent", () => {
  it("a link sent with the rule skipped is still sent without it once the settings load", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "w1" });
    const music: Profile = { ...profile, id: "m", name: "Müzik" };
    const { result, rerender } = renderHook(
      ({ active }: { active: Profile | null }) =>
        useDownloadActions({
          state: { pathExists: true, url: "", filterMenuNotify: false } as any,
          items: [],
          activeProfile: active,
          outputDir: "C:/Music",
          smartMode: true,
          profiles: active ? [active, music] : [],
          metaThumb: null,
          metaDisplayTitle: "",
          t: (key: string) => key,
          pushNotification: vi.fn(),
          upsertItem: vi.fn(),
          removeItem: vi.fn(),
          ignoredIds: { current: new Set<string>() },
          openModal: vi.fn(),
          closeModal: vi.fn(),
          notify: vi.fn(),
          setField: vi.fn()
        }),
      { initialProps: { active: null as Profile | null } }
    );
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "w1", { skipRule: true }));
    rerender({ active: profile });
    await vi.waitFor(() => expect(ipcMock.startDownload).toHaveBeenCalledTimes(1));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "w1", url: "https://soundcloud.com/a", profileId: "music" });
  });
});

describe("the 'downloading with' notice", () => {
  it("shows a profile name with $ patterns as written", async () => {
    const active: Profile = { ...profile, id: "default", name: "Default" };
    const odd: Profile = { ...profile, id: "odd", name: "Rock $& $' $$" };
    ipcMock.matchUrlRule.mockResolvedValue({ ruleId: "r", label: "", pattern: "x", profileId: "odd", profileName: odd.name });
    ipcMock.startDownload.mockResolvedValue({ id: "n1" });
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Music",
        smartMode: true,
        profiles: [active, odd],
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => (key === "smart.notify.using" ? "✨ Downloading with {name}" : key),
        pushNotification: vi.fn(),
        upsertItem: vi.fn(),
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify,
        setField: vi.fn()
      })
    );
    await act(() => result.current.startDownloadFromUrl("https://x.example/a", "n1"));
    expect(notify).toHaveBeenCalledWith("✨ Downloading with Rock $& $' $$");
  });
});

describe("the folder check follows the profile the download uses", () => {
  const active: Profile = { ...profile, id: "default", name: "Default", settings: { ...profile.settings, outputDir: "C:/Video" } };
  const musicProfile: Profile = { ...profile, id: "m", name: "Müzik", settings: { ...profile.settings, outputDir: "D:/Music" } };
  const match = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "m", profileName: "Müzik" };

  const folderSetup = (pathExists: boolean) => {
    const pushNotification = vi.fn();
    const openModal = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists, url: "", filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Video",
        defaultOutput: "C:/ArcFall",
        smartMode: true,
        profiles: [active, musicProfile],
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification,
        upsertItem: vi.fn(),
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal,
        closeModal: vi.fn(),
        notify: vi.fn(),
        setField: vi.fn()
      })
    );
    return { result, pushNotification, openModal };
  };

  it("a rule's profile whose folder is gone is not started, and the bar's folder window stays shut", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.pathExists.mockResolvedValue(false);
    const { result, pushNotification, openModal } = folderSetup(true);
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "f1"));
    expect(ipcMock.pathExists).toHaveBeenCalledWith({ path: "D:/Music" });
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(pushNotification).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.output", type: "warning" }));
    // The folder window edits the profile the bar shows (the active one here), not Müzik's.
    expect(openModal).not.toHaveBeenCalled();
  });

  it("a rule's profile with a folder downloads even when the active profile's folder is missing", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.pathExists.mockResolvedValue(true);
    ipcMock.startDownload.mockResolvedValue({ id: "f2" });
    const { result } = folderSetup(false);
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "f2"));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "f2", url: "https://soundcloud.com/a", profileId: "m" });
  });

  it("the folder window opens when the missing folder is the one the bar shows", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.pathExists.mockResolvedValue(false);
    const { result, openModal } = folderSetup(true);
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "f3", { shownProfileId: "m" }));
    expect(openModal).toHaveBeenCalledWith("path");
  });
});

describe("handleRetryWithCookies", () => {
  // Smart Mode started the card with "music"; the screen shows "default".
  const shown: Profile = { ...profile, id: "default", name: "Default", settings: { ...profile.settings, outputDir: "C:/Video" } };
  const music: Profile = {
    ...profile,
    id: "music",
    name: "Müzik",
    settings: { ...profile.settings, cookiesBrowser: "firefox", cookiesFromBrowser: false }
  };
  const card = { ...failedCard, profileId: "music", cookieRetry: true } as DownloadItem;
  const retrySetup = () => {
    const upsertItem = vi.fn();
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false } as any,
        items: [card],
        activeProfile: shown,
        profiles: [shown, music],
        outputDir: "C:/Video",
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification: vi.fn(),
        upsertItem,
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify,
        setField: vi.fn()
      })
    );
    return { result, upsertItem, notify };
  };

  it("retry_with_cookies_uses_card_profile", async () => {
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: { id: "card-1" } });
    const { result, upsertItem } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(ipcMock.restartWithBrowserCookies).toHaveBeenCalledWith({ id: "card-1", profileId: "music" });
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(upsertItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: "card-1", status: "started", cookiesBrowser: "firefox", cookieRetry: false, error: undefined })
    );
    expect("tvWarn" in upsertItem.mock.calls.at(-1)![0]).toBe(true);
    // The 🍪 button and Settings show it at once, without a reload.
    expect(noteCookiesOn).toHaveBeenCalledWith("music", "firefox");
  });

  it("a browser picked from the list is sent and recorded", async () => {
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "edge", job: { id: "card-1" } });
    const { result, upsertItem } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card, "edge"));
    expect(ipcMock.restartWithBrowserCookies).toHaveBeenCalledWith({ id: "card-1", profileId: "music", browser: "edge" });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ cookiesBrowser: "edge" }));
  });

  it("retry_with_cookies_unfrozen_starts_fresh", async () => {
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: null });
    ipcMock.startDownload.mockResolvedValue({ id: "card-1" });
    const { result: r2, upsertItem } = retrySetup();
    await act(() => r2.current.handleRetryWithCookies(card));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "card-1", url: "https://example.com/v", profileId: "music" });
    // The profile list in hand is from before the retry (cookies off): the card still records
    // the browser Rust now sends, so a second failure reads as a cookie failure, not a login wall.
    expect(upsertItem.mock.calls[0][0]).toMatchObject({ id: "card-1", cookiesBrowser: "firefox" });
  });

  it("the card names the browser Rust used, not the one the renderer last saw", async () => {
    // Settings changed the profile to Brave a moment ago; the list in hand still says Firefox.
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "brave", job: { id: "card-1" } });
    const { result, upsertItem } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ cookiesBrowser: "brave" }));
  });

  it("a double click on 'Retry with cookies' restarts once", async () => {
    let answer!: (v: unknown) => void;
    ipcMock.restartWithBrowserCookies.mockReturnValue(new Promise(r => (answer = r)));
    const { result } = retrySetup();
    await act(async () => {
      const both = [result.current.handleRetryWithCookies(card), result.current.handleRetryWithCookies(card)];
      answer({ browser: "firefox", job: { id: "card-1" } });
      await Promise.all(both);
    });
    expect(ipcMock.restartWithBrowserCookies).toHaveBeenCalledTimes(1);
    // Free again once it answered.
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: { id: "card-1" } });
    await act(() => result.current.handleRetryWithCookies(card));
    expect(ipcMock.restartWithBrowserCookies).toHaveBeenCalledTimes(2);
  });

  it("a refused retry says why in the interface language", async () => {
    ipcMock.restartWithBrowserCookies.mockRejectedValue("Choose a browser for cookies first.");
    const { result, notify } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("settings.errors.chooseBrowser", "error");
  });

  it("a retry refused for another reason never shows Rust's English line", async () => {
    ipcMock.restartWithBrowserCookies.mockRejectedValue("Output directory is not in the allowed list.");
    const { result, notify } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(notify).toHaveBeenCalledWith("notification.messages.restartedFailed", "error");
  });

  it("a retry refused after Rust saved cookies on reloads Settings so 🍪 shows the truth", async () => {
    // Rust writes cookies on to the profile before it checks the folder and queues the job.
    loadSettings.mockClear();
    ipcMock.restartWithBrowserCookies.mockRejectedValue("Output directory is not in the allowed list.");
    const { result } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(loadSettings).toHaveBeenCalledTimes(1);
  });

  it("a retry refused because no browser is chosen saves nothing, so nothing is reloaded", async () => {
    loadSettings.mockClear();
    ipcMock.restartWithBrowserCookies.mockRejectedValue("Choose a browser for cookies first.");
    const { result } = retrySetup();
    await act(() => result.current.handleRetryWithCookies(card));
    expect(loadSettings).not.toHaveBeenCalled();
  });
});

describe("ask for format", () => {
  const active: Profile = { ...profile, id: "default", name: "Default", settings: { ...profile.settings, outputDir: "C:/Video" } };
  const musicProfile: Profile = { ...profile, id: "m", name: "Müzik", settings: { ...profile.settings, outputDir: "D:/Music", audioOnly: true } };
  const match = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "m", profileName: "Müzik" };
  const choice = {
    formatId: "399+140",
    convert: false,
    container: "mp4",
    label: "1080p · AV1 + AAC",
    audioOnly: false,
    title: "Big Buck Bunny",
    uploader: "Blender",
    thumb: "https://i.example/t.jpg"
  };

  const askSetup = () => {
    const upsertItem = vi.fn();
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: true, url: "", filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Video",
        smartMode: true,
        profiles: [active, musicProfile],
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification: vi.fn(),
        upsertItem,
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal: vi.fn(),
        closeModal: vi.fn(),
        notify,
        setField: vi.fn()
      })
    );
    return { result, upsertItem, notify };
  };

  beforeEach(() => {
    appSettings.askFormatAlways = false;
    appSettings.askPartsAlways = false;
    useAskFormat.setState({ once: false, partsOnce: false, queue: [], cardMade: false });
  });

  const sections = { items: [{ title: "Intro", start: 0, end: 10 }, { start: 60, end: 120 }], exact: false };
  const answer = { kind: "video" as const, title: "T", uploader: null, thumb: null, durationSec: 600, formats: [], chapters: [] };

  it("both modes on: one request with both steps; parts then format; the start carries sections and choice", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "s1" });
    const { result, upsertItem } = askSetup();
    appSettings.askFormatAlways = true;
    appSettings.askPartsAlways = true;
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "s1"));
    expect(useAskFormat.getState().queue).toHaveLength(1);
    expect(useAskFormat.getState().queue[0].steps).toEqual({ parts: true, format: true });
    await act(() => result.current.startAskedParts(useAskFormat.getState().queue[0], sections, answer));
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    const head = useAskFormat.getState().queue[0];
    expect(head).toEqual(expect.objectContaining({ partsDone: true, sections, answer }));
    await act(() => result.current.startAsked(head, choice));
    expect(ipcMock.startDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", sections, formatChoice: choice }));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", sections }));
    expect(useAskFormat.getState().queue).toEqual([]);
  });

  it("parts only: Download starts with sections, no format window", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "s2" });
    const { result, upsertItem } = askSetup();
    appSettings.askPartsAlways = true;
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "s2"));
    expect(useAskFormat.getState().queue[0].steps).toEqual({ parts: true, format: false });
    await act(() => result.current.startAskedParts(useAskFormat.getState().queue[0], sections, { ...answer, thumb: "https://example.com/t.jpg" }));
    // The parts window already read the title and thumbnail: the card shows them, not "~".
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "s2", title: "T", thumb: "https://example.com/t.jpg" }));
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(ipcMock.startDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "s2", sections }));
    expect(ipcMock.startDownload.mock.calls[0][0].formatChoice).toBeUndefined();
  });

  it("parts only + whole video: starts with the profile, unasked", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "s3" });
    const { result } = askSetup();
    appSettings.askPartsAlways = true;
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "s3"));
    await act(() => result.current.startAskedParts(useAskFormat.getState().queue[0], null, answer));
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
    expect(ipcMock.startDownload.mock.calls[0][0].sections).toBeUndefined();
  });

  it("a playlist answer starts with the profile and says parts are not chosen for lists", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "s4" });
    const { result, notify } = askSetup();
    const req = { url: "https://example.com/list", profileId: "default", id: "s4", steps: { parts: true, format: true } };
    useAskFormat.setState({ queue: [req] });
    await act(() => result.current.startAskedWithProfile(req, true));
    expect(notify).toHaveBeenCalledWith("parts.notify.playlist", "warning");
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
  });

  it("restart without frozen copy keeps the card's sections", async () => {
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "s5" });
    const { result } = askSetup();
    const card = { id: "s5", url: "https://example.com/v", status: "error", title: "~", profileId: "default", sections } as DownloadItem;
    await act(() => result.current.handleRestart(card));
    expect(ipcMock.startDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "s5", sections }));
  });

  it("asking_creates_no_card", async () => {
    useAskFormat.setState({ once: true });
    ipcMock.matchUrlRule.mockResolvedValue(match);
    const { result, upsertItem } = askSetup();
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "a1"));
    expect(upsertItem).not.toHaveBeenCalled();
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    // The Smart Mode rule picked the profile when the link was sent.
    // shownProfileId: the profile the user could see when the link was sent (the bar's).
    expect(useAskFormat.getState().queue).toEqual([
      { url: "https://soundcloud.com/a", profileId: "m", id: "a1", shownProfileId: "default", steps: { parts: false, format: true } }
    ]);
  });

  it("an asked link started with a rule's profile says which profile it used", async () => {
    useAskFormat.setState({ once: true });
    ipcMock.matchUrlRule.mockResolvedValue(match);
    ipcMock.startDownload.mockResolvedValue({ id: "a1" });
    const { result, notify } = askSetup();
    await act(() => result.current.startDownloadFromUrl("https://soundcloud.com/a", "a1"));
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(notify).toHaveBeenCalledWith("smart.notify.using");
    // The bar showed the same profile: nothing to say.
    notify.mockClear();
    useAskFormat.setState({ queue: [{ url: "https://soundcloud.com/b", profileId: "m", id: "b1", shownProfileId: "m", steps: { parts: false, format: true } }] });
    await act(() => result.current.startAskedWithProfile(useAskFormat.getState().queue[0], false));
    expect(notify).not.toHaveBeenCalledWith("smart.notify.using");
  });

  it("always mode asks too, and off mode does not", async () => {
    ipcMock.matchUrlRule.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "a2" });
    const { result, upsertItem } = askSetup();
    appSettings.askFormatAlways = true;
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "a2"));
    expect(useAskFormat.getState().queue).toHaveLength(1);
    expect(upsertItem).not.toHaveBeenCalled();
    appSettings.askFormatAlways = false;
    await act(() => result.current.startDownloadFromUrl("https://example.com/w", "a3"));
    expect(useAskFormat.getState().queue).toHaveLength(1);
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
  });

  it("a card started with a choice keeps it, and its Restart with nothing frozen starts with it again", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "a5" });
    const { result, upsertItem } = askSetup();
    useAskFormat.setState({ queue: [{ url: "https://soundcloud.com/a", profileId: "m", id: "a5", steps: { parts: false, format: true } }] });
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "a5", formatChoice: choice }));
    ipcMock.startDownload.mockClear();
    ipcMock.restartDownload.mockResolvedValue(null);
    const card = { id: "a5", url: "https://soundcloud.com/a", status: "error", title: "~", profileId: "m", formatChoice: choice } as DownloadItem;
    await act(() => result.current.handleRestart(card));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({
      id: "a5",
      url: "https://soundcloud.com/a",
      profileId: "m",
      formatChoice: choice
    });
  });

  it("a chosen card's Retry with cookies with nothing frozen starts with the choice", async () => {
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: null });
    ipcMock.startDownload.mockResolvedValue({ id: "a6" });
    const { result } = askSetup();
    const card = { id: "a6", url: "https://soundcloud.com/a", status: "error", title: "~", profileId: "m", formatChoice: choice } as DownloadItem;
    await act(() => result.current.handleRetryWithCookies(card));
    expect(ipcMock.startDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "a6", formatChoice: choice }));
  });

  it("a Pick-a-format restart keeps the new choice on the card", async () => {
    ipcMock.restartWithFormat.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = askSetup();
    useAskFormat.setState({ queue: [{ url: "https://example.com/v", profileId: "default", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } }] });
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", formatChoice: choice }));
    expect("tvWarn" in upsertItem.mock.calls.at(-1)![0]).toBe(true);
  });

  it("retry_is_never_asked", async () => {
    appSettings.askFormatAlways = true;
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "card-1" });
    const { result } = setup();
    await act(() => result.current.handleRestart(failedCard));
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
  });

  it("choice_starts_with_formatChoice", async () => {
    appSettings.askFormatAlways = true;
    ipcMock.startDownload.mockResolvedValue({ id: "a4" });
    const { result, upsertItem } = askSetup();
    useAskFormat.setState({ queue: [{ url: "https://soundcloud.com/a", profileId: "m", id: "a4", steps: { parts: false, format: true } }] });
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({
      id: "a4",
      url: "https://soundcloud.com/a",
      profileId: "m",
      formatChoice: choice
    });
    // No second rule lookup: the profile is the one chosen when the link was sent.
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(upsertItem).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a4",
        format: "mp4",
        quality: "1080p · AV1 + AAC",
        title: "Big Buck Bunny",
        thumb: "https://i.example/t.jpg",
        outputDir: "D:/Music",
        profileId: "m"
      })
    );
    // The shown request is done and a card was made.
    expect(useAskFormat.getState().queue).toEqual([]);
  });

  it("a choice turns once off when the queue empties", async () => {
    useAskFormat.setState({ once: true, queue: [{ url: "https://example.com/v", profileId: "default", id: "a5", steps: { parts: false, format: true } }] });
    ipcMock.startDownload.mockResolvedValue({ id: "a5" });
    const { result } = askSetup();
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(useAskFormat.getState().once).toBe(false);
  });

  it("a choice whose folder went missing makes no card and keeps once on", async () => {
    useAskFormat.setState({ once: true, queue: [{ url: "https://soundcloud.com/a", profileId: "m", id: "a6", steps: { parts: false, format: true } }] });
    ipcMock.pathExists.mockResolvedValue(false);
    const { result, upsertItem } = askSetup();
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(upsertItem).not.toHaveBeenCalled();
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(useAskFormat.getState().once).toBe(true);
    // Same for "Download with profile".
    useAskFormat.setState({ queue: [{ url: "https://soundcloud.com/a", profileId: "m", id: "a7", steps: { parts: false, format: true } }] });
    await act(() => result.current.startAskedWithProfile(useAskFormat.getState().queue[0], false));
    expect(useAskFormat.getState().once).toBe(true);
  });

  it("a card made while more links wait turns once off after the last one", async () => {
    const waiting = { url: "https://example.com/w", profileId: "default", id: "a9", steps: { parts: false, format: true } };
    useAskFormat.setState({ once: true, queue: [{ url: "https://example.com/v", profileId: "default", id: "a8", steps: { parts: false, format: true } }, waiting] });
    ipcMock.startDownload.mockResolvedValue({ id: "a8" });
    const { result } = askSetup();
    await act(() => result.current.startAsked(useAskFormat.getState().queue[0], choice));
    expect(useAskFormat.getState().queue).toEqual([waiting]);
    expect(useAskFormat.getState().once).toBe(true);
    act(() => useAskFormat.getState().finishCurrent(false));
    expect(useAskFormat.getState().once).toBe(false);
  });

  it("a choice for a failed card restarts it with the format", async () => {
    ipcMock.restartWithFormat.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = askSetup();
    const req = { url: "https://example.com/v", profileId: "default", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } };
    useAskFormat.setState({ queue: [req] });
    await act(() => result.current.startAsked(req, choice));
    expect(ipcMock.restartWithFormat).toHaveBeenCalledWith({
      id: "card-1",
      formatId: "399+140",
      convert: false,
      container: "mp4",
      audioOnly: false,
      label: "1080p · AV1 + AAC"
    });
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", status: "started", quality: "1080p · AV1 + AAC" }));
    expect(useAskFormat.getState().queue).toEqual([]);
  });

  it("a choice for a failed card with nothing frozen starts the link fresh with the choice", async () => {
    ipcMock.restartWithFormat.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = askSetup();
    const req = { url: "https://example.com/v", profileId: "m", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } };
    useAskFormat.setState({ queue: [req] });
    await act(() => result.current.startAsked(req, choice));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({
      id: "card-1",
      url: "https://example.com/v",
      profileId: "m",
      formatChoice: choice
    });
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", quality: "1080p · AV1 + AAC", outputDir: "D:/Music" }));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(useAskFormat.getState().queue).toEqual([]);
  });

  it("a refused restart with a choice says so and starts nothing", async () => {
    ipcMock.restartWithFormat.mockRejectedValue(new Error("folder not allowed"));
    const { result, upsertItem, notify } = askSetup();
    const req = { url: "https://example.com/v", profileId: "default", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } };
    useAskFormat.setState({ once: true, queue: [req] });
    await act(() => result.current.startAsked(req, choice));
    expect(notify).toHaveBeenCalledWith("notification.messages.restartedFailed", "error");
    expect(ipcMock.startDownload).not.toHaveBeenCalled();
    expect(upsertItem).not.toHaveBeenCalled();
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(useAskFormat.getState().once).toBe(true);
  });

  it("Download with profile on a Pick-a-format request restarts the card's frozen copy", async () => {
    ipcMock.restartDownload.mockResolvedValue({ id: "card-1" });
    const { result, upsertItem } = setup();
    const req = { url: "https://example.com/v", profileId: "default", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } };
    for (const playlist of [false, true]) {
      ipcMock.restartDownload.mockClear();
      useAskFormat.setState({ once: true, queue: [req] });
      await act(() => result.current.startAskedWithProfile(req, playlist));
      expect(ipcMock.restartDownload).toHaveBeenCalledWith({ id: "card-1" });
      expect(ipcMock.startDownload).not.toHaveBeenCalled();
      expect(useAskFormat.getState().queue).toEqual([]);
      // A restart makes no new card.
      expect(useAskFormat.getState().once).toBe(true);
    }
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", status: "started" }));
  });

  it("pick_format_restart_keeps_once", async () => {
    ipcMock.restartWithFormat.mockResolvedValue({ id: "card-1" });
    const { result } = askSetup();
    const req = { url: "https://example.com/v", profileId: "default", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } };
    useAskFormat.setState({ once: true, queue: [req] });
    await act(() => result.current.startAsked(req, choice));
    // A restart makes no new card: the user's next link is still asked.
    expect(useAskFormat.getState().once).toBe(true);
  });

  it("missing_folder_is_reported_before_asking", async () => {
    useAskFormat.setState({ once: true });
    ipcMock.matchUrlRule.mockResolvedValue(null);
    const pushNotification = vi.fn();
    const openModal = vi.fn();
    const { result } = renderHook(() =>
      useDownloadActions({
        state: { pathExists: false, url: "", filterMenuNotify: false } as any,
        items: [],
        activeProfile: active,
        outputDir: "C:/Video",
        smartMode: true,
        profiles: [active, musicProfile],
        metaThumb: null,
        metaDisplayTitle: "",
        t: (key: string) => key,
        pushNotification,
        upsertItem: vi.fn(),
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        openModal,
        closeModal: vi.fn(),
        notify: vi.fn(),
        setField: vi.fn()
      })
    );
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "f1"));
    expect(useAskFormat.getState().queue).toEqual([]);
    expect(pushNotification).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.output" }));
    expect(openModal).toHaveBeenCalledWith("path");
    expect(useAskFormat.getState().once).toBe(true);
  });

  it("handlePickFormat asks for the failed card with its own profile", () => {
    const { result } = askSetup();
    act(() => result.current.handlePickFormat({ ...failedCard, profileId: "m" } as DownloadItem));
    expect(useAskFormat.getState().queue).toEqual([
      { url: "https://example.com/v", profileId: "m", id: "card-1", restartId: "card-1", steps: { parts: false, format: true } }
    ]);
  });

  it("playlist_answer_downloads_with_profile", async () => {
    useAskFormat.setState({ once: true, queue: [{ url: "https://example.com/list", profileId: "m", id: "p1", steps: { parts: false, format: true } }] });
    ipcMock.startDownload.mockResolvedValue({ id: "p1" });
    const { result, notify } = askSetup();
    await act(() => result.current.startAskedWithProfile(useAskFormat.getState().queue[0], true));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "p1", url: "https://example.com/list", profileId: "m" });
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("askFormat.notify.playlist", "warning");
    expect(useAskFormat.getState().queue).toEqual([]);
    // Not asked, so once stays on for the next single video.
    expect(useAskFormat.getState().once).toBe(true);
  });

  it("downloading with the profile (no playlist) counts as a card for once", async () => {
    useAskFormat.setState({ once: true, queue: [{ url: "https://example.com/v", profileId: "default", id: "p2", steps: { parts: false, format: true } }] });
    ipcMock.startDownload.mockResolvedValue({ id: "p2" });
    const { result, notify } = askSetup();
    await act(() => result.current.startAskedWithProfile(useAskFormat.getState().queue[0], false));
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalledWith("askFormat.notify.playlist", "warning");
    expect(useAskFormat.getState().once).toBe(false);
  });
});

describe("a start refused for its format offers Pick a format", () => {
  it("formatPick is set from the start error", async () => {
    ipcMock.startDownload.mockRejectedValue(new Error("ERROR: [youtube] x: Requested format is not available"));
    const { result, upsertItem } = setup();
    await act(() => result.current.startDownloadFromUrl("https://example.com/v", "card-8"));
    expect(upsertItem).toHaveBeenLastCalledWith(expect.objectContaining({ id: "card-8", status: "error", formatPick: true }));
  });
});

describe("Try without downloading", () => {
  it("dry_run_starts_with_active_profile_and_flag", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "t1" });
    appSettings.askFormatAlways = true;
    const enqueue = vi.spyOn(useAskFormat.getState(), "enqueue");
    try {
      const { result, upsertItem } = setup();
      const done = { ...failedCard, status: "completed", profileId: "other", formatChoice: { formatId: "18", convert: false, container: "mp4", label: "360p" } } as DownloadItem;
      await act(() => result.current.handleDryRun(done));
      expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
      const sent = ipcMock.startDownload.mock.calls[0][0];
      expect(sent).toMatchObject({ url: "https://example.com/v", profileId: "music", dryRun: true });
      expect(sent.formatChoice).toBeUndefined();
      // A new card, not the finished one.
      expect(sent.id).not.toBe("card-1");
      expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: sent.id, dryRun: true, formatChoice: undefined }));
    } finally {
      appSettings.askFormatAlways = false;
      enqueue.mockRestore();
    }
  });

  it("Retry with cookies on a trial with nothing frozen stays a trial", async () => {
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: null });
    ipcMock.startDownload.mockResolvedValue({ id: "t1" });
    const { result } = setup();
    const trial = { ...failedCard, id: "t1", profileId: "music", dryRun: true, formatChoice: { formatId: "18", convert: false, container: "mp4", label: "360p" } } as DownloadItem;
    await act(() => result.current.handleRetryWithCookies(trial));
    const sent = ipcMock.startDownload.mock.calls[0][0];
    expect(sent).toMatchObject({ id: "t1", dryRun: true });
    expect(sent.formatChoice).toBeUndefined();
  });

  it("Pick a format on a trial restarts the trial instead of asking", async () => {
    ipcMock.restartDownload.mockResolvedValue({ id: "t1" });
    const enqueue = vi.spyOn(useAskFormat.getState(), "enqueue");
    try {
      const { result } = setup();
      await act(async () => result.current.handlePickFormat({ ...failedCard, id: "t1", dryRun: true } as DownloadItem));
      expect(enqueue).not.toHaveBeenCalled();
      expect(ipcMock.restartDownload).toHaveBeenCalledWith({ id: "t1" });
    } finally {
      enqueue.mockRestore();
    }
  });

  it("two quick clicks on Try without downloading make one trial", async () => {
    let answer!: (v: unknown) => void;
    ipcMock.startDownload.mockReturnValue(new Promise(r => (answer = r)));
    const { result } = setup();
    const done = { ...failedCard, status: "completed" } as DownloadItem;
    await act(async () => {
      const both = [result.current.handleDryRun(done), result.current.handleDryRun(done)];
      answer({ id: "x" });
      await Promise.all(both);
    });
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
  });

  it("a trial leaves the URL bar alone even when it holds the same link", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "t1" });
    const { result, setField } = setup("https://example.com/v");
    await act(() => result.current.handleDryRun({ ...failedCard, status: "completed" } as DownloadItem));
    expect(ipcMock.startDownload).toHaveBeenCalledTimes(1);
    expect(setField).not.toHaveBeenCalledWith("url", "");
  });

  it("a trial's toasts say trial, not download", async () => {
    ipcMock.startDownload.mockResolvedValue({ id: "t1" });
    const { result, pushNotification, notify } = setup();
    await act(() => result.current.handleDryRun({ ...failedCard, status: "completed" } as DownloadItem));
    expect(pushNotification).toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.trialStarted" }));
    expect(pushNotification).not.toHaveBeenCalledWith(expect.objectContaining({ message: "notification.messages.downloadStarted" }));
    ipcMock.restartDownload.mockResolvedValue({ id: "t1" });
    await act(() => result.current.handleRestart({ ...failedCard, id: "t1", dryRun: true } as DownloadItem));
    expect(notify).toHaveBeenLastCalledWith("notification.messages.trialRestarted");
    ipcMock.restartWithBrowserCookies.mockResolvedValue({ browser: "firefox", job: { id: "t1" } });
    await act(() => result.current.handleRetryWithCookies({ ...failedCard, id: "t1", profileId: "music", dryRun: true } as DownloadItem));
    expect(notify).toHaveBeenLastCalledWith("notification.messages.trialRestarted");
  });

  it("a trial card with nothing frozen restarts as a trial again", async () => {
    ipcMock.restartDownload.mockResolvedValue(null);
    ipcMock.startDownload.mockResolvedValue({ id: "t1" });
    const { result } = setup();
    await act(() => result.current.handleRestart({ ...failedCard, id: "t1", profileId: "music", dryRun: true } as DownloadItem));
    expect(ipcMock.startDownload).toHaveBeenCalledWith({ id: "t1", url: "https://example.com/v", profileId: "music", dryRun: true });
  });
});

describe("Update and retry (a site change an older yt-dlp cannot follow)", () => {
  const card = { ...failedCard, ytdlpUpdate: true } as DownloadItem;
  const scanWith = (ytdlpUpdate: string | null) => ({ tools: [], ytdlpUpdate });

  const fakeDeps = (opts: { newer: string | null; ok?: boolean; error?: string }) => {
    const rescan = vi.fn(async () => {
      useDependencyStore.setState({ scan: scanWith(opts.newer) });
    });
    const install = vi.fn(async () => [{ tool: "ytdlp" as const, ok: opts.ok ?? true, error: opts.error }]);
    useDependencyStore.setState({ installing: false, scan: null, rescan, install });
    return { rescan, install };
  };

  beforeEach(() => {
    useDownloads.setState({ items: [card] });
    ipcMock.restartDownload.mockResolvedValue({ id: "card-1" });
  });

  it("looks for a newer yt-dlp, installs it and restarts the card", async () => {
    const { rescan, install } = fakeDeps({ newer: "2026.12.20" });
    const { result } = setup();
    await act(() => result.current.handleUpdateAndRetry(card));
    expect(rescan).toHaveBeenCalledWith(true);
    expect(install).toHaveBeenCalledTimes(1);
    expect(ipcMock.restartDownload).toHaveBeenCalledWith({ id: "card-1" });
  });

  it("with nothing newer it installs nothing, does not retry and drops the button", async () => {
    const { install } = fakeDeps({ newer: null });
    const { result, upsertItem, notify } = setup();
    await act(() => result.current.handleUpdateAndRetry(card));
    expect(install).not.toHaveBeenCalled();
    expect(ipcMock.restartDownload).not.toHaveBeenCalled();
    expect(upsertItem).toHaveBeenCalledWith({ id: "card-1", ytdlpUpdate: false });
    expect(notify).toHaveBeenCalledWith("notification.messages.ytdlpAlreadyLatest", "warning");
  });

  it("waits while another download may still run yt-dlp", async () => {
    const { rescan } = fakeDeps({ newer: "2026.12.20" });
    useDownloads.setState({ items: [card, { ...failedCard, id: "other", status: "downloading" } as DownloadItem] });
    const { result, notify } = setup();
    await act(() => result.current.handleUpdateAndRetry(card));
    expect(rescan).not.toHaveBeenCalled();
    expect(ipcMock.restartDownload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("downloadCard.updateWaits", "warning");
  });

  it("a failed install says so and does not retry", async () => {
    fakeDeps({ newer: "2026.12.20", ok: false, error: "network" });
    const { result, notify } = setup();
    await act(() => result.current.handleUpdateAndRetry(card));
    expect(ipcMock.restartDownload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("notification.messages.ytdlpUpdateFailed", "error");
  });

  it("a restart clears the button", async () => {
    fakeDeps({ newer: "2026.12.20" });
    const { result, upsertItem } = setup();
    await act(() => result.current.handleUpdateAndRetry(card));
    expect(upsertItem).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", status: "started", ytdlpUpdate: false }));
  });
});
