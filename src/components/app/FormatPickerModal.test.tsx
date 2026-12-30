// @vitest-environment jsdom
// The "Ask for format" window: loading, errors, the list, the info line and the choice it sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FormatEntry, FormatsAnswer, Profile, ProfileSettings } from "../../lib/ipc/types";
import { advancedProfileDefaults } from "../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({ listFormats: vi.fn() }));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

import { FormatPickerModal, FormatPickerHost } from "./FormatPickerModal";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";
import { useAskFormat } from "../../features/askFormat/useAskFormat";

const tr = translations.turkish;

const row = (over: Partial<FormatEntry> & { id: string; ext: string }): FormatEntry => ({
  vcodec: null,
  acodec: null,
  width: null,
  height: null,
  fps: null,
  tbr: null,
  abr: null,
  filesize: null,
  filesizeApprox: null,
  language: null,
  formatNote: null,
  ...over
});

// yt-dlp's order: worst → best.
const ROWS: FormatEntry[] = [
  row({ id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 129, filesize: 3_000_000, language: "en" }),
  row({ id: "251-drc", ext: "webm", vcodec: "none", acodec: "opus", abr: 135, filesize: 3_400_000, formatNote: "medium, DRC" }),
  row({ id: "251", ext: "webm", vcodec: "none", acodec: "opus", abr: 135, filesize: 3_500_000, language: "en" }),
  row({ id: "18", ext: "mp4", vcodec: "avc1.42001E", acodec: "mp4a.40.2", height: 360, width: 640, fps: 30, tbr: 500, filesize: 10_000_000 }),
  row({ id: "248", ext: "webm", vcodec: "vp9", acodec: "none", height: 1080, width: 1920, fps: 30, tbr: 2500, filesize: 50_000_000 }),
  row({ id: "399", ext: "mp4", vcodec: "av01.0.09M.08", acodec: "none", height: 1080, width: 1920, fps: 60, tbr: 3000, filesizeApprox: 60_000_000 })
];

const video = (formats: FormatEntry[] = ROWS): FormatsAnswer => ({
  kind: "video",
  title: "Big Buck Bunny",
  uploader: "Blender",
  thumb: "https://i.example/t.jpg",
  durationSec: 600,
  formats,
  chapters: []
});

const SETTINGS: ProfileSettings = {
  outputDir: null,
  fileName: [{ kind: "field", field: "title" }],
  audioOnly: false,
  quality: "1080p",
  audioFormat: "mp3",
  writeSubs: false,
  subLangs: "",
  embedSubs: false,
  embedThumbnail: false,
  embedMetadata: true,
  ...advancedProfileDefaults
};
const profileWith = (over: Partial<ProfileSettings> = {}): Profile => ({ id: "p1", name: "Video", settings: { ...SETTINGS, ...over } });

const REQ = { url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", profileId: "p1", id: "r1", steps: { parts: false, format: true } };

const open = (over: { profile?: Profile; request?: typeof REQ; layerAbove?: boolean } = {}) => {
  const onPick = vi.fn();
  const onWithProfile = vi.fn();
  const onCancel = vi.fn();
  render(
    <FormatPickerModal
      request={over.request ?? REQ}
      profile={over.profile ?? profileWith()}
      onPick={onPick}
      onWithProfile={onWithProfile}
      onCancel={onCancel}
      layerAbove={over.layerAbove ?? false}
    />
  );
  return { onPick, onWithProfile, onCancel };
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dialog = () => screen.getByRole("dialog");
const optionIds = () => screen.getAllByRole("option").map(o => o.getAttribute("data-format-id"));

beforeEach(() => useMenuStore.setState({ language: "turkish" }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FormatPickerModal", () => {
  it("loading_then_list", async () => {
    let answer!: (a: FormatsAnswer) => void;
    ipcMock.listFormats.mockReturnValue(new Promise(r => (answer = r)));
    open();
    expect(screen.getByText(tr["askFormat.loading"])).toBeTruthy();
    expect(screen.getByRole("button", { name: tr["askFormat.cancel"] })).toBeTruthy();
    expect(ipcMock.listFormats).toHaveBeenCalledWith({ url: REQ.url, profileId: "p1" });
    await act(async () => answer(video()));
    expect(screen.queryByText(tr["askFormat.loading"])).toBeNull();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    expect(screen.getByText("Big Buck Bunny")).toBeTruthy();
  });

  it("error_offers_retry_profile_cancel", async () => {
    ipcMock.listFormats.mockRejectedValueOnce(new Error("ERROR: [youtube] x: Sign in to confirm you're not a bot"));
    const { onWithProfile, onCancel } = open();
    await waitFor(() => expect(screen.getByText(tr["notification.messages.downloadError.botCheckNoCookies"])).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.withProfile"] }));
    expect(onWithProfile).toHaveBeenCalledWith(REQ, false);
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.cancel"] }));
    expect(onCancel).toHaveBeenCalled();
    ipcMock.listFormats.mockResolvedValueOnce(video());
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.retry"] }));
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    expect(ipcMock.listFormats).toHaveBeenCalledTimes(2);
  });

  it("rust_fetch_failures_are_translated", async () => {
    const cases: Array<[string, string]> = [
      ["Timed out fetching formats.", "askFormat.error.timeout"],
      ["yt-dlp returned no formats data.", "askFormat.error.noData"],
      ["Could not start yt-dlp.", "askFormat.error.spawn"],
      ["The cookie file could not be read.", "notification.messages.downloadError.cookieFileUnreadable"]
    ];
    for (const [raw, key] of cases) {
      expect(tr[key], key).toBeTruthy();
      ipcMock.listFormats.mockRejectedValueOnce(raw);
      open();
      await waitFor(() => expect(screen.getByText(tr[key])).toBeTruthy());
      cleanup();
    }
  });

  it("zero_formats_message", async () => {
    ipcMock.listFormats.mockResolvedValue(video([]));
    const { onWithProfile } = open();
    await waitFor(() => expect(screen.getByText(tr["askFormat.none"])).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.withProfile"] }));
    expect(onWithProfile).toHaveBeenCalledWith(REQ, false);
  });

  it("a playlist answer closes the window and downloads with the profile", async () => {
    ipcMock.listFormats.mockResolvedValue({ kind: "playlist" });
    const { onWithProfile } = open();
    await waitFor(() => expect(onWithProfile).toHaveBeenCalledWith(REQ, true));
  });

  it("tabs_filter_rows", async () => {
    ipcMock.listFormats.mockResolvedValue(video([...ROWS, row({ id: "sb0", ext: "mhtml", vcodec: "none", acodec: "none" })]));
    open();
    await waitFor(() => screen.getAllByRole("option"));
    // The profile's pick (1080p video + best audio) opens on the video tab, best first.
    expect(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.video"])) }).getAttribute("aria-selected")).toBe("true");
    expect(optionIds()).toEqual(["399", "248"]);
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.audio"])) }));
    expect(optionIds()).toEqual(["251-drc", "251", "140"]);
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.both"])) }));
    expect(optionIds()).toEqual(["18"]);
    expect(screen.queryByText("sb0")).toBeNull();
  });

  it("an audio row shows its language and a DRC tag", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.audio"])) }));
    const drc = screen.getAllByRole("option").find(o => o.getAttribute("data-format-id") === "251-drc")!;
    expect(drc.textContent).toContain("DRC");
    const en = screen.getAllByRole("option").find(o => o.getAttribute("data-format-id") === "140")!;
    expect(en.textContent).toContain("en");
    expect(en.textContent).toContain("AAC");
  });

  it("a combined row with an unknown audio codec shows it as unknown", async () => {
    ipcMock.listFormats.mockResolvedValue(video([...ROWS, row({ id: "hls-720", ext: "mp4", vcodec: "avc1.4d401f", acodec: null, height: 720 })]));
    open();
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.both"])) }));
    const hls = screen.getAllByRole("option").find(o => o.getAttribute("data-format-id") === "hls-720")!;
    expect(hls.textContent).toContain("H.264 + ?");
  });

  it("preselects_profile_pick_with_badge", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    const top = screen.getAllByRole("option")[0];
    expect(top.getAttribute("data-format-id")).toBe("399");
    expect(top.getAttribute("aria-selected")).toBe("true");
    expect(top.textContent).toContain(tr["askFormat.profilePick"]);
  });

  it("info_line_lists_skipped", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open({ profile: profileWith({ quality: "1080p", audioOnly: true, audioFormat: "mp3" }) });
    await waitFor(() => screen.getAllByRole("option"));
    expect(dialog().textContent).toContain("Bu indirmede uygulanmayacak: Kalite (1080p), Yalnız ses (MP3)");
  });

  it("no info line when nothing is set aside", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open({ profile: profileWith({ quality: "best" }) });
    await waitFor(() => screen.getAllByRole("option"));
    expect(dialog().textContent).not.toContain("Bu indirmede uygulanmayacak");
  });

  it("convert_switch_defaults", async () => {
    // The profile's pick 399 (AV1, mp4) + 251 (Opus, webm) merges into webm (yt-dlp: codecs fit webm).
    ipcMock.listFormats.mockResolvedValue(video());
    open({ profile: profileWith({ recodeVideo: "mp4" }) });
    await waitFor(() => screen.getAllByRole("option"));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    cleanup();
    open({ profile: profileWith({ remuxVideo: "mp4" }) });
    await waitFor(() => screen.getAllByRole("option"));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    cleanup();
    open();
    await waitFor(() => screen.getAllByRole("option"));
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("the switch is hidden when the result already is the target", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open({ profile: profileWith({ recodeVideo: "webm" }) });
    await waitFor(() => screen.getAllByRole("option"));
    // 399 + 251 → webm = the target.
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.audio"])) }));
    // 399 (mp4) + 140 (m4a) → mp4: the switch appears.
    fireEvent.click(screen.getAllByRole("option").find(o => o.getAttribute("data-format-id") === "140")!);
    expect(screen.getByRole("switch")).toBeTruthy();
  });

  it("audio_only_choice_has_no_convert_switch", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onPick } = open({ profile: profileWith({ audioOnly: true, remuxVideo: "mkv" }) });
    await waitFor(() => screen.getAllByRole("option"));
    // The profile's pick is an audio row only: no switch, and the choice is not converted.
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.download"] }));
    // Rust then embeds no subtitles, as for an audio-only profile.
    expect(onPick).toHaveBeenCalledWith(REQ, expect.objectContaining({ convert: false, audioOnly: true }));
  });

  it("playlist_note_for_video_in_list", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open({ request: { ...REQ, url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL123" } });
    await waitFor(() => screen.getAllByRole("option"));
    expect(screen.getByText(tr["askFormat.inList"])).toBeTruthy();
    cleanup();
    open();
    await waitFor(() => screen.getAllByRole("option"));
    expect(screen.queryByText(tr["askFormat.inList"])).toBeNull();
  });

  it("download_disabled_without_selection", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    const download = screen.getByRole("button", { name: tr["askFormat.download"] }) as HTMLButtonElement;
    expect(download.disabled).toBe(false);
    // Clicking the selected video clears it; audio 251 stays selected → still downloadable.
    fireEvent.click(screen.getAllByRole("option")[0]);
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.audio"])) }));
    fireEvent.click(screen.getAllByRole("option").find(o => o.getAttribute("aria-selected") === "true")!);
    expect(download.disabled).toBe(true);
  });

  it("total_size_shown", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    // 399 (~60 MB, an estimate) + 251 (3.5 MB) → "~63.5 MB".
    expect(screen.getByTestId("format-total").textContent).toContain("~63.5 MB");
  });

  it("keyboard", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onCancel } = open();
    await waitFor(() => screen.getAllByRole("option"));
    const list = screen.getByRole("listbox");
    // ↓ moves to 248, Space selects it (replacing 399).
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: " " });
    const opts = screen.getAllByRole("option");
    expect(opts[1].getAttribute("aria-selected")).toBe("true");
    expect(opts[0].getAttribute("aria-selected")).toBe("false");
    // → switches to the audio tab, ← back.
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.audio"])) }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: new RegExp(escape(tr["askFormat.tab.video"])) }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });

  it("Ctrl+Tab on the list switches tabs (Shift goes back) and keeps focus on the list", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    const tabSelected = (key: string) =>
      screen.getByRole("tab", { name: new RegExp(escape(tr[key])) }).getAttribute("aria-selected");
    const list = screen.getByRole("listbox");
    expect(tabSelected("askFormat.tab.video")).toBe("true");
    fireEvent.keyDown(list, { key: "Tab", ctrlKey: true });
    expect(tabSelected("askFormat.tab.audio")).toBe("true");
    expect(document.activeElement).toBe(list);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Tab", ctrlKey: true, shiftKey: true });
    expect(tabSelected("askFormat.tab.video")).toBe("true");
  });

  it("Tab stays inside the window, unless a prompt above it is open", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getAllByRole("option"));
    const buttons = Array.from(dialog().querySelectorAll<HTMLElement>("button:not([disabled])"));
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
    cleanup();
    open({ layerAbove: true });
    await waitFor(() => screen.getAllByRole("option"));
    const covered = Array.from(dialog().querySelectorAll<HTMLElement>("button:not([disabled])"));
    const end = covered[covered.length - 1];
    end.focus();
    fireEvent.keyDown(end, { key: "Tab" });
    expect(document.activeElement).toBe(end);
  });

  it("a prompt above the window (dependencies, clipboard) keeps Escape", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onCancel } = open({ layerAbove: true });
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("pick_starts_download_and_finishes", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onPick } = open();
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.download"] }));
    expect(onPick).toHaveBeenCalledWith(REQ, {
      formatId: "399+251",
      convert: false,
      container: "webm",
      label: "1080p60 · AV1 + Opus",
      audioOnly: false,
      title: "Big Buck Bunny",
      uploader: "Blender",
      thumb: "https://i.example/t.jpg"
    });
  });

  it("the convert switch is sent", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onPick } = open({ profile: profileWith({ recodeVideo: "mp4" }) });
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.download"] }));
    expect(onPick).toHaveBeenCalledWith(REQ, expect.objectContaining({ convert: true, container: "webm" }));
  });
});

describe("FormatPickerModal with the parts window's answer", () => {
  it("uses the answer the parts window fetched (no second listFormats call)", () => {
    open({ request: { ...REQ, answer: video(), partsDone: true } as typeof REQ });
    expect(ipcMock.listFormats).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  });
});

describe("FormatPickerHost shows the parts window first", () => {
  beforeEach(() => useAskFormat.setState({ once: false, queue: [], cardMade: false }));
  it("parts step pending → parts window; once advanced → format window", async () => {
    ipcMock.listFormats.mockResolvedValue({ ...video(), chapters: [{ title: "Intro", startSec: 0, endSec: 10 }] });
    useAskFormat.setState({ queue: [{ ...REQ, steps: { parts: true, format: true } }] });
    const onPartsDone = vi.fn((_req, sections, answer) => useAskFormat.getState().advance({ sections: sections ?? undefined, answer }));
    render(<FormatPickerHost layerAbove={false} profiles={[profileWith()]} activeProfile={profileWith()} onPick={vi.fn()} onWithProfile={vi.fn()} onPartsDone={onPartsDone} />);
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(screen.getByRole("button", { name: tr["parts.whole"] }));
    await waitFor(() => screen.getAllByRole("option"));
    expect(ipcMock.listFormats).toHaveBeenCalledTimes(1);
  });
});

describe("FormatPickerHost", () => {
  beforeEach(() => useAskFormat.setState({ once: true, queue: [], cardMade: false }));

  it("shows the head of the queue; Cancel ends it and keeps once on", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    useAskFormat.setState({ queue: [REQ, { ...REQ, id: "r2", steps: { parts: false, format: true } }] });
    render(<FormatPickerHost layerAbove={false} profiles={[profileWith()]} activeProfile={profileWith()} onPick={vi.fn()} onWithProfile={vi.fn()} onPartsDone={vi.fn()} />);
    await waitFor(() => screen.getAllByRole("option"));
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.cancel"] }));
    expect(useAskFormat.getState().queue).toEqual([{ ...REQ, id: "r2" }]);
    expect(useAskFormat.getState().once).toBe(true);
    // The next request opens a fresh window.
    await waitFor(() => expect(ipcMock.listFormats).toHaveBeenCalledTimes(2));
  });

  it("an answer that arrives after Cancel does nothing", async () => {
    let answer!: (a: FormatsAnswer) => void;
    ipcMock.listFormats.mockReturnValue(new Promise(r => (answer = r)));
    useAskFormat.setState({ queue: [REQ] });
    const onWithProfile = vi.fn();
    render(<FormatPickerHost layerAbove={false} profiles={[profileWith()]} activeProfile={profileWith()} onPick={vi.fn()} onWithProfile={onWithProfile} onPartsDone={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: tr["askFormat.cancel"] }));
    expect(useAskFormat.getState().queue).toEqual([]);
    // A playlist answer would download with the profile: not after Cancel.
    await act(async () => answer({ kind: "playlist" }));
    expect(onWithProfile).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("nothing is shown with an empty queue", () => {
    render(<FormatPickerHost layerAbove={false} profiles={[]} activeProfile={null} onPick={vi.fn()} onWithProfile={vi.fn()} onPartsDone={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
