// @vitest-environment jsdom
// The "Choose parts" window: chapters, time ranges, their checks and what it sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FormatsAnswer, Profile, ProfileSettings } from "../../lib/ipc/types";
import { advancedProfileDefaults } from "../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({ listFormats: vi.fn() }));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));
vi.mock("../../lib/errorHandler", () => ({ reportError: (err: any) => String(err?.message ?? err) }));

import { SectionsPickerModal } from "./SectionsPickerModal";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const en = translations.english;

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

const REQ = { url: "https://www.youtube.com/watch?v=x", profileId: "p1", id: "r1", steps: { parts: true, format: false } };
const CHAPTERS = [
  { title: "Intro", startSec: 0, endSec: 65 },
  { title: "Main", startSec: 65, endSec: 600 }
];
const video = (chapters = CHAPTERS): FormatsAnswer => ({
  kind: "video",
  title: "Big Buck Bunny",
  uploader: "Blender",
  thumb: null,
  durationSec: 600,
  formats: [],
  chapters
});

const open = (over: { profile?: Profile; request?: typeof REQ } = {}) => {
  const onDone = vi.fn();
  const onWithProfile = vi.fn();
  const onCancel = vi.fn();
  render(
    <SectionsPickerModal
      request={over.request ?? REQ}
      profile={over.profile ?? profileWith()}
      onDone={onDone}
      onWithProfile={onWithProfile}
      onCancel={onCancel}
      layerAbove={false}
    />
  );
  return { onDone, onWithProfile, onCancel };
};

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const startInputs = () => screen.getAllByLabelText(en["parts.start"]) as HTMLInputElement[];
const endInputs = () => screen.getAllByLabelText(en["parts.end"]) as HTMLInputElement[];

beforeEach(() => useMenuStore.setState({ language: "english" }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SectionsPickerModal", () => {
  it("lists chapters and starts with one empty range row", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getByText("Intro"));
    expect(screen.getByText("Main")).toBeTruthy();
    expect(screen.getByText("0:00–1:05")).toBeTruthy();
    expect(screen.getAllByRole("checkbox", { name: /Intro|Main/ })).toHaveLength(2);
    expect(startInputs()).toHaveLength(1);
    expect(endInputs()[0].placeholder).toBe(en["parts.toEnd"]);
    expect(button(en["parts.download"]).disabled).toBe(true);
  });

  it("no chapters says so and still allows a range", async () => {
    ipcMock.listFormats.mockResolvedValue(video([]));
    open();
    await waitFor(() => screen.getByText(en["parts.noChapters"]));
    fireEvent.change(startInputs()[0], { target: { value: "1:00" } });
    expect(button(en["parts.download"]).disabled).toBe(false);
  });

  it("a bad row shows its reason and disables Download", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(screen.getByRole("checkbox", { name: /Intro/ }));
    fireEvent.change(startInputs()[0], { target: { value: "2:00" } });
    fireEvent.change(endInputs()[0], { target: { value: "1:00" } });
    expect(screen.getByText(en["parts.err.order"])).toBeTruthy();
    expect(button(en["parts.download"]).disabled).toBe(true);
    fireEvent.change(endInputs()[0], { target: { value: "11:00" } });
    expect(screen.getByText("The video is 10:00 long")).toBeTruthy();
  });

  it("Download sends the chosen parts", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onDone } = open();
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(screen.getByRole("checkbox", { name: /Intro/ }));
    fireEvent.click(button(en["parts.addRange"]));
    fireEvent.change(startInputs()[1], { target: { value: "1:00" } });
    fireEvent.change(endInputs()[1], { target: { value: "2:00" } });
    expect(screen.getByText("2 parts")).toBeTruthy();
    fireEvent.click(button(en["parts.download"]));
    expect(onDone).toHaveBeenCalledWith(
      REQ,
      { items: [{ title: "Intro", start: 0, end: 65 }, { start: 60, end: 120 }], exact: false },
      video()
    );
  });

  it("a range row can be removed", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open();
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(button(en["parts.addRange"]));
    expect(startInputs()).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: en["parts.removeRange"] })[0]);
    expect(startInputs()).toHaveLength(1);
  });

  it("Download whole video sends null", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onDone } = open();
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(button(en["parts.whole"]));
    expect(onDone).toHaveBeenCalledWith(REQ, null, video());
  });

  it("exact cut is sent when on, hidden for an audio-only profile", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    const { onDone } = open();
    await waitFor(() => screen.getByText("Intro"));
    fireEvent.click(screen.getByRole("checkbox", { name: /Intro/ }));
    fireEvent.click(screen.getByRole("switch", { name: en["parts.exact"] }));
    fireEvent.click(button(en["parts.download"]));
    expect(onDone.mock.calls[0][1].exact).toBe(true);
    cleanup();
    open({ profile: profileWith({ audioOnly: true }) });
    await waitFor(() => screen.getByText("Intro"));
    expect(screen.queryByRole("switch", { name: en["parts.exact"] })).toBeNull();
  });

  it("a playlist answer starts with the profile", async () => {
    ipcMock.listFormats.mockResolvedValue({ kind: "playlist" });
    const { onWithProfile } = open();
    await waitFor(() => expect(onWithProfile).toHaveBeenCalledWith(REQ, true));
  });

  it("an error answer shows the reason with retry and profile buttons", async () => {
    ipcMock.listFormats.mockRejectedValueOnce(new Error("ERROR: [youtube] x: Video unavailable"));
    const { onWithProfile } = open();
    await waitFor(() => screen.getByRole("button", { name: en["askFormat.retry"] }));
    expect(screen.getByRole("dialog").textContent).toMatch(/unavailable/i);
    fireEvent.click(button(en["askFormat.withProfile"]));
    expect(onWithProfile).toHaveBeenCalledWith(REQ, false);
    ipcMock.listFormats.mockResolvedValue(video());
    fireEvent.click(button(en["askFormat.retry"]));
    await waitFor(() => screen.getByText("Intro"));
  });

  it("says Next when the format step follows", async () => {
    ipcMock.listFormats.mockResolvedValue(video());
    open({ request: { ...REQ, steps: { parts: true, format: true } } });
    await waitFor(() => screen.getByText("Intro"));
    expect(screen.getByRole("button", { name: en["parts.next"] })).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["parts.download"] })).toBeNull();
  });

  it("uses an answer already fetched", async () => {
    open({ request: { ...REQ, answer: video() } as typeof REQ });
    expect(screen.getByText("Intro")).toBeTruthy();
    expect(ipcMock.listFormats).not.toHaveBeenCalled();
  });
});
