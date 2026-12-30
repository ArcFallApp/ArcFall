// The format window's pure rules: tabs, order, what a click selects, what is sent to Rust.
import { describe, expect, it } from "vitest";
import { advancedProfileDefaults, type FormatEntry, type ProfileSettings } from "../../lib/ipc/types";
import {
  bothCodecs,
  choiceLabel,
  convertTarget,
  formatIdOf,
  profilePick,
  resultContainer,
  selectRow,
  skippedSettings,
  sortBest,
  tabOf,
  totalSize,
  type Selection
} from "./formatChoice";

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

const ROWS: FormatEntry[] = [
  row({ id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 129, tbr: 129, filesize: 3_000_000 }),
  row({ id: "18", ext: "mp4", vcodec: "avc1.42001E", acodec: "mp4a.40.2", height: 360, width: 640, fps: 30, tbr: 500, filesize: 10_000_000 }),
  row({ id: "248", ext: "webm", vcodec: "vp9", acodec: "none", height: 1080, width: 1920, fps: 30, tbr: 2500, filesize: 50_000_000 }),
  row({ id: "251", ext: "webm", vcodec: "none", acodec: "opus", abr: 135, tbr: 135, filesize: 3_500_000 }),
  row({ id: "399", ext: "mp4", vcodec: "av01.0.09M.08", acodec: "none", height: 1080, width: 1920, fps: 60, tbr: 3000, filesizeApprox: 60_000_000 })
];

const PLAIN: ProfileSettings = {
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
const settings = (over: Partial<ProfileSettings> = {}): ProfileSettings => ({ ...PLAIN, ...over });

describe("formatChoice", () => {
  it("sort_best_first", () => {
    expect(sortBest(ROWS).map(r => r.id)).toEqual(["399", "248", "18", "251", "140"]);
  });

  it("tabs come from the codecs", () => {
    expect(ROWS.map(tabOf)).toEqual(["audio", "both", "video", "audio", "video"]);
  });

  it("select_video_then_audio", () => {
    let sel: Selection = {};
    sel = selectRow(sel, ROWS[4], ROWS);
    sel = selectRow(sel, ROWS[0], ROWS);
    expect(sel).toEqual({ video: "399", audio: "140" });
  });

  it("second_video_replaces_first", () => {
    let sel: Selection = { video: "399", audio: "140" };
    sel = selectRow(sel, ROWS[2], ROWS);
    expect(sel).toEqual({ video: "248", audio: "140" });
  });

  it("combined_clears_split", () => {
    const sel = selectRow({ video: "399", audio: "140" }, ROWS[1], ROWS);
    expect(sel).toEqual({ combined: "18" });
    expect(selectRow(sel, ROWS[2], ROWS)).toEqual({ video: "248" });
  });

  it("clicking a selected row again clears it", () => {
    expect(selectRow({ video: "399", audio: "140" }, ROWS[4], ROWS)).toEqual({ audio: "140" });
    expect(selectRow({ combined: "18" }, ROWS[1], ROWS)).toEqual({});
  });

  it("video_alone_gets_best_audio", () => {
    expect(formatIdOf({ video: "399" }, ROWS)).toBe("399+251");
    expect(formatIdOf({ video: "399" }, ROWS.filter(r => tabOf(r) !== "audio"))).toBe("399");
  });

  it("audio_only_choice", () => {
    expect(formatIdOf({ audio: "140" }, ROWS)).toBe("140");
    expect(formatIdOf({ combined: "18" }, ROWS)).toBe("18");
    expect(formatIdOf({ video: "248", audio: "140" }, ROWS)).toBe("248+140");
    expect(formatIdOf({}, ROWS)).toBeNull();
  });

  it("container_rules", () => {
    expect(resultContainer({ video: "399", audio: "140" }, ROWS)).toBe("mp4");
    expect(resultContainer({ video: "248", audio: "251" }, ROWS)).toBe("webm");
    expect(resultContainer({ video: "248", audio: "140" }, ROWS)).toBe("mkv");
    expect(resultContainer({ combined: "18" }, ROWS)).toBe("mp4");
    expect(resultContainer({ audio: "251" }, ROWS)).toBe("webm");
    // the automatic best audio (251, webm) counts
    expect(resultContainer({ video: "399" }, ROWS)).toBe("webm");
  });

  it("merged container follows yt-dlp's get_compatible_ext: codecs first, then extensions", () => {
    const v = (id: string, ext: string, vcodec: string | null) => row({ id, ext, vcodec, acodec: "none", height: 720 });
    const a = (id: string, ext: string, acodec: string | null) => row({ id, ext, vcodec: "none", acodec });
    const pick = (video: FormatEntry, audio: FormatEntry) => resultContainer({ video: video.id, audio: audio.id }, [video, audio]);
    expect(pick(v("1", "mp4", "av01.0.09M.08"), a("2", "webm", "opus"))).toBe("webm"); // AV1 + Opus fit webm
    expect(pick(v("1", "mp4", "av01.0.09M.08"), a("2", "m4a", "mp4a.40.2"))).toBe("mp4");
    expect(pick(v("1", "m4v", "avc1.4d401f"), a("2", "m4a", "mp4a.40.2"))).toBe("mp4"); // codecs win over ext
    expect(pick(v("1", "mp4", "avc1.4d401f"), a("2", "mp3", "mp3"))).toBe("mp4"); // mp3 is in mp4's ext set
    expect(pick(v("1", "m4v", null), a("2", "m4a", null))).toBe("m4v"); // unknown codecs: the video's ext
    expect(pick(v("1", "webm", null), a("2", "weba", null))).toBe("webm");
    expect(pick(v("1", "webm", "vp9"), a("2", "m4a", "mp4a.40.2"))).toBe("mkv");
  });

  it("profile_pick_720_cap", () => {
    const rows = [...ROWS, row({ id: "136", ext: "mp4", vcodec: "avc1.4d401f", acodec: "none", height: 720, fps: 30, tbr: 1200 })];
    expect(profilePick(rows, settings({ quality: "720p" }))).toEqual({ video: "136", audio: "251" });
    expect(profilePick(ROWS, settings({ quality: "1080p" }))).toEqual({ video: "399", audio: "251" });
    expect(profilePick(ROWS, settings({ quality: "best" }))).toEqual({ combined: "18" });
    expect(profilePick(ROWS, settings({ quality: "bestvideo+bestaudio/best" }))).toEqual({ video: "399", audio: "251" });
  });

  it("profile_pick reads the height cap the way Rust's argv builder does", () => {
    const rows = [...ROWS, row({ id: "136", ext: "mp4", vcodec: "avc1.4d401f", acodec: "none", height: 720, fps: 30, tbr: 1200 })];
    const pick720 = { video: "136", audio: "251" };
    // Rust takes the first digit run of a plain quality ...
    expect(profilePick(rows, settings({ quality: "720p60" }))).toEqual(pick720);
    expect(profilePick(rows, settings({ quality: "720" }))).toEqual(pick720);
    expect(profilePick(rows, settings({ quality: " 720p " }))).toEqual(pick720);
    // ... and passes an explicit format string through, whose height<= yt-dlp applies.
    expect(profilePick(rows, settings({ quality: "bestvideo[height<=720]+bestaudio/best" }))).toEqual(pick720);
  });

  it("profile_pick_audio_only", () => {
    expect(profilePick(ROWS, settings({ audioOnly: true }))).toEqual({ audio: "251" });
  });

  it("skipped_lists_quality_and_audio_only", () => {
    expect(skippedSettings(settings({ quality: "1080p", audioOnly: true, audioFormat: "mp3", audioLanguage: "tr" }), "mp4")).toEqual([
      { key: "quality", detail: "1080p" },
      { key: "audioOnly", detail: "MP3" },
      { key: "audioLanguage", detail: "tr" }
    ]);
  });

  it("skipped_empty_for_plain_profile", () => {
    expect(skippedSettings(settings({ quality: "best" }), "mp4")).toEqual([]);
    expect(skippedSettings(settings({ quality: "bestvideo+bestaudio/best", embedThumbnail: true }), "mkv")).toEqual([]);
  });

  it("a best-looking quality that still caps or narrows is listed", () => {
    const q = "bestvideo[height<=720]+bestaudio";
    expect(skippedSettings(settings({ quality: q }), "mkv")).toEqual([{ key: "quality", detail: q }]);
    expect(skippedSettings(settings({ quality: "bestaudio" }), "mkv")).toEqual([{ key: "quality", detail: "bestaudio" }]);
    // Rust reads a quality with no digits and no format syntax as plain best.
    expect(skippedSettings(settings({ quality: "" }), "mkv")).toEqual([]);
    expect(skippedSettings(settings({ quality: "bestvideo" }), "mkv")).toEqual([]);
  });

  it("webm_thumbnail_is_listed", () => {
    expect(skippedSettings(settings({ quality: "best", embedThumbnail: true }), "webm")).toEqual([{ key: "thumbnailInWebm" }]);
    expect(skippedSettings(settings({ quality: "best", embedThumbnail: false }), "webm")).toEqual([]);
  });

  it("convert_target_rules", () => {
    expect(convertTarget(settings({ recodeVideo: "mp4" }), "webm")).toEqual({ kind: "recode", target: "mp4", defaultOn: false });
    expect(convertTarget(settings({ remuxVideo: "mkv" }), "mp4")).toEqual({ kind: "remux", target: "mkv", defaultOn: true });
    expect(convertTarget(settings({ remuxVideo: "mkv" }), "mkv")).toBeNull();
    expect(convertTarget(settings(), "mp4")).toBeNull();
    // recode wins over remux, as in Rust's argv builder
    expect(convertTarget(settings({ recodeVideo: "webm", remuxVideo: "mp4" }), "mp4")?.kind).toBe("recode");
  });

  it("convert_target_hidden_for_audio_only", () => {
    // An audio-only choice is never put into a video container (the profile rule never converts audio either).
    expect(convertTarget(settings({ remuxVideo: "mkv" }), "webm", false)).toBeNull();
    expect(convertTarget(settings({ recodeVideo: "mp4" }), "m4a", false)).toBeNull();
    expect(convertTarget(settings({ remuxVideo: "mkv" }), "webm", true)?.kind).toBe("remux");
  });

  it("a stream whose audio codec is unknown stays combined and says so", () => {
    // yt-dlp treats an unknown audio codec as "has audio" (its merger would map 0:a:0), so the row
    // is a combined one; the label must not read like a video-only stream.
    const hls = row({ id: "hls-720", ext: "mp4", vcodec: "avc1.4d401f", acodec: null, height: 720 });
    expect(tabOf(hls)).toBe("both");
    expect(choiceLabel({ combined: "hls-720" }, [hls])).toBe("720p · H.264 + ?");
    expect(bothCodecs(hls)).toBe("H.264 + ?");
    expect(bothCodecs(ROWS[1])).toBe("H.264 + AAC");
  });

  it("label_and_size", () => {
    expect(choiceLabel({ video: "399", audio: "251" }, ROWS)).toBe("1080p60 · AV1 + Opus");
    expect(choiceLabel({ video: "248" }, ROWS)).toBe("1080p · VP9 + Opus");
    expect(choiceLabel({ combined: "18" }, ROWS)).toBe("360p · H.264 + AAC");
    expect(choiceLabel({ audio: "140" }, ROWS)).toBe("AAC 129k");
    expect(totalSize({ video: "248", audio: "251" }, ROWS)).toEqual({ bytes: 53_500_000, approx: false });
    expect(totalSize({ video: "399", audio: "140" }, ROWS)).toEqual({ bytes: 63_000_000, approx: true });
    expect(totalSize({}, ROWS)).toBeNull();
    expect(totalSize({ audio: "x" }, [row({ id: "x", ext: "m4a", vcodec: "none", acodec: "mp4a" })])).toBeNull();
  });

  it("a part with no size at all leaves the total unknown, not the other part's size", () => {
    const rows = [row({ id: "v", ext: "mp4", vcodec: "avc1", acodec: "none", height: 1080 }), ROWS.find(r => r.id === "140")!];
    expect(totalSize({ video: "v", audio: "140" }, rows)).toBeNull();
  });

  it("a selection naming ids the list no longer has sends only what it still finds", () => {
    expect(formatIdOf({ combined: "gone" }, ROWS)).toBeNull();
    expect(formatIdOf({ video: "gone", audio: "gone" }, ROWS)).toBeNull();
    // A known audio with a vanished video downloads the audio alone (no best audio is added).
    expect(formatIdOf({ video: "gone", audio: "251" }, ROWS)).toBe("251");
    expect(formatIdOf({ video: "248", audio: "gone" }, ROWS)).toBe("248+251");
    // Clicking a row keeps the other tab's stale id as is; it is dropped when sent.
    expect(selectRow({ video: "gone", audio: "gone" }, ROWS[0], ROWS)).toEqual({ video: "gone", audio: "140" });
  });

  it("profilePick with no rows, or an audio-only profile without audio, picks nothing", () => {
    expect(profilePick([], settings())).toEqual({});
    expect(profilePick([], settings({ quality: "720p" }))).toEqual({});
    expect(profilePick([], settings({ audioOnly: true }))).toEqual({});
    const videoOnly = ROWS.filter(r => tabOf(r) === "video");
    expect(profilePick(videoOnly, settings({ audioOnly: true }))).toEqual({});
    // A video profile without any audio row still picks the video.
    expect(profilePick(videoOnly, settings({ quality: "1080p" }))).toEqual({ video: "399" });
  });
});

describe("the best audio follows yt-dlp's own order", () => {
  // yt-dlp lists formats worst → best: a dub or a -drc copy may have a higher bit rate but sorts
  // before the original track.
  const AUDIO = [
    row({ id: "251-1", ext: "webm", vcodec: "none", acodec: "opus", abr: 160, language: "de", formatNote: "German, medium" }),
    row({ id: "251-drc", ext: "webm", vcodec: "none", acodec: "opus", abr: 150, formatNote: "English original (default), medium, DRC" }),
    row({ id: "251", ext: "webm", vcodec: "none", acodec: "opus", abr: 130, formatNote: "English original (default), medium" }),
    row({ id: "248", ext: "webm", vcodec: "vp9", acodec: "none", height: 1080, fps: 30, tbr: 2500 })
  ];

  it("best_audio_skips_dub_and_drc", () => {
    expect(profilePick(AUDIO, settings({ audioOnly: true }))).toEqual({ audio: "251" });
    expect(formatIdOf({ video: "248" }, AUDIO)).toBe("248+251");
  });
});
