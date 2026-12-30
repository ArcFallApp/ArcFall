// The format window's pure rules: which tab a row belongs to, the order, what a click selects,
// the format id and container sent to Rust, and which profile settings the choice sets aside.
import type { FormatEntry, ProfileSettings } from "../../lib/ipc/types";

export type Tab = "both" | "video" | "audio";

/** One combined file, or at most one video + one audio stream. */
export type Selection = { combined?: string; video?: string; audio?: string };

const hasCodec = (c: string | null) => c !== null && c !== "none";

export function tabOf(f: FormatEntry): Tab {
  if (f.vcodec === "none" || (!hasCodec(f.vcodec) && f.height === null && hasCodec(f.acodec))) return "audio";
  if (f.acodec === "none") return "video";
  return "both";
}

const n = (v: number | null) => v ?? 0;
const audioRate = (f: FormatEntry) => f.abr ?? f.tbr ?? 0;

/** Best first: height ↓, fps ↓, bit rate ↓ (an audio row has no height, so it sorts by bit rate). */
export function sortBest(rows: FormatEntry[]): FormatEntry[] {
  return [...rows].sort(
    (a, b) => n(b.height) - n(a.height) || n(b.fps) - n(a.fps) || n(b.tbr ?? b.abr) - n(a.tbr ?? a.abr)
  );
}

/** yt-dlp's own "bestaudio": it lists formats worst → best, preferring the original language over
 * dubs and a plain track over its -drc copy, so the last audio row wins (not the highest bit rate). */
function bestAudio(rows: FormatEntry[]): FormatEntry | undefined {
  return rows.filter(r => tabOf(r) === "audio").at(-1);
}

/** A click on `row`: choosing a combined file clears the split choice and vice versa; a second
 * video replaces the first; clicking a selected row clears it. */
export function selectRow(sel: Selection, row: FormatEntry, _rows: FormatEntry[]): Selection {
  const tab = tabOf(row);
  if (tab === "both") return sel.combined === row.id ? {} : { combined: row.id };
  const next: Selection = { ...(sel.video ? { video: sel.video } : {}), ...(sel.audio ? { audio: sel.audio } : {}) };
  if (next[tab] === row.id) delete next[tab];
  else next[tab] = row.id;
  return next;
}

/** The rows a selection downloads: a video without an audio gets the best audio. */
function chosenRows(sel: Selection, rows: FormatEntry[]): FormatEntry[] {
  const byId = (id?: string) => (id === undefined ? undefined : rows.find(r => r.id === id));
  if (sel.combined !== undefined) {
    const c = byId(sel.combined);
    return c ? [c] : [];
  }
  const video = byId(sel.video);
  const audio = byId(sel.audio) ?? (video ? bestAudio(rows) : undefined);
  return [video, audio].filter((r): r is FormatEntry => r !== undefined);
}

export function formatIdOf(sel: Selection, rows: FormatEntry[]): string | null {
  const chosen = chosenRows(sel, rows);
  return chosen.length ? chosen.map(r => r.id).join("+") : null;
}

// yt-dlp's get_compatible_ext (utils/_utils.py), used for a merge when no --merge-output-format
// is given (a chosen format never sends one).
const MERGE_CODECS: Array<[string, Set<string>]> = [
  ["mp4", new Set(["av1", "hevc", "avc1", "mp4a", "ac-4", "h264", "aacl", "ec-3"])],
  ["webm", new Set(["av1", "vp9", "vp8", "opus", "vrbs", "vp9x", "vp8x"])]
];
const MERGE_EXTS = [
  new Set(["mp3", "mp4", "m4a", "m4p", "m4b", "m4r", "m4v", "ismv", "isma", "mov"]),
  new Set(["webm", "weba"])
];
const mergeCodec = (c: string | null) => (c ? c.split(".")[0].replaceAll("0", "").toLowerCase() : null);

function mergedExt(v: FormatEntry, a: FormatEntry): string {
  const vc = mergeCodec(v.vcodec);
  const ac = mergeCodec(a.acodec);
  for (const [ext, codecs] of MERGE_CODECS) if (vc && ac && codecs.has(vc) && codecs.has(ac)) return ext;
  const exts = new Set([v.ext, a.ext]);
  if (exts.size === 1 || MERGE_EXTS.some(set => [...exts].every(e => set.has(e)))) return v.ext;
  return "mkv";
}

/** The file's extension: a single stream keeps its own; a merge gets what yt-dlp picks. */
export function resultContainer(sel: Selection, rows: FormatEntry[]): string {
  const chosen = chosenRows(sel, rows);
  if (chosen.length === 1) return chosen[0].ext;
  if (chosen.length === 0) return "";
  return mergedExt(chosen[0], chosen[1]);
}

/** A quality Rust passes to yt-dlp as it is (args_builder.rs base_format_string). */
const isExplicitFormat = (q: string) =>
  ["best", "bestvideo", "worstvideo", "bestaudio", "bestvideo+bestaudio/best"].includes(q) || /[[\]+=/]/.test(q);

/** The height a profile's quality caps the video at, as Rust reads it: an explicit format string's
 * `height<=N`, else the quality's first digit run ("720p60" → 720). */
const heightCap = (quality: string) => {
  const q = quality.trim();
  const m = isExplicitFormat(q) ? /height\s*<=\s*(\d+)/.exec(q) : /(\d+)/.exec(q);
  return m ? Number(m[1]) : null;
};

const PLAIN_BEST = ["best", "bestvideo", "bestvideo+bestaudio", "bestvideo+bestaudio/best", "best/bestvideo+bestaudio"];

/** A quality that asks for nothing narrower than the best: one of the plain best strings, or (as
 * Rust reads it) a quality with no format syntax and no digits. */
const isPlainBest = (quality: string) => {
  const q = quality.trim();
  return isExplicitFormat(q) ? PLAIN_BEST.includes(q) : heightCap(q) === null;
};

/** What the profile would download from these rows, marked "Profile's choice" in the window. */
export function profilePick(rows: FormatEntry[], settings: ProfileSettings): Selection {
  const audio = bestAudio(rows);
  const withAudio = (video?: FormatEntry): Selection =>
    video ? { video: video.id, ...(audio ? { audio: audio.id } : {}) } : audio ? { audio: audio.id } : {};
  if (settings.audioOnly) return audio ? { audio: audio.id } : {};
  const videos = sortBest(rows.filter(r => tabOf(r) === "video"));
  const cap = heightCap(settings.quality);
  if (cap !== null) return withAudio(videos.find(v => n(v.height) <= cap) ?? videos[videos.length - 1]);
  if (settings.quality === "best") {
    const combined = sortBest(rows.filter(r => tabOf(r) === "both"))[0];
    if (combined) return { combined: combined.id };
  }
  return withAudio(videos[0]);
}

/** Profile settings a chosen format sets aside, for the window's info line. A quality that only
 * says "best" is not listed: the choice is that already. */
export function skippedSettings(settings: ProfileSettings, container: string): Array<{ key: string; detail?: string }> {
  const out: Array<{ key: string; detail?: string }> = [];
  if (!isPlainBest(settings.quality)) out.push({ key: "quality", detail: settings.quality });
  if (settings.audioOnly) out.push({ key: "audioOnly", detail: settings.audioFormat.toUpperCase() });
  if (settings.audioLanguage.trim()) out.push({ key: "audioLanguage", detail: settings.audioLanguage.trim() });
  if (settings.embedThumbnail && container === "webm") out.push({ key: "thumbnailInWebm" });
  return out;
}

/** The profile's "re-encode"/"change container" target for the window's switch: recode starts
 * off (slow, lossy), remux on; no switch when the file is already that format. Recode wins over
 * remux, as in Rust's argv builder. */
export function convertTarget(
  settings: ProfileSettings,
  container: string,
  hasVideo = true
): { kind: "recode" | "remux"; target: string; defaultOn: boolean } | null {
  // An audio-only choice is never put into a video container (the profile rule never converts audio).
  if (!hasVideo) return null;
  const t =
    settings.recodeVideo !== "none"
      ? { kind: "recode" as const, target: settings.recodeVideo, defaultOn: false }
      : settings.remuxVideo !== "none"
        ? { kind: "remux" as const, target: settings.remuxVideo, defaultOn: true }
        : null;
  return t && t.target !== container ? t : null;
}

const CODECS: Array<[RegExp, string]> = [
  [/^av01/, "AV1"],
  [/^(vp9|vp09)/, "VP9"],
  [/^vp8/, "VP8"],
  [/^(avc|h264)/, "H.264"],
  [/^(hev|hvc|h265)/, "H.265"],
  [/^mp4a|^aac/, "AAC"],
  [/^opus/, "Opus"],
  [/^mp3/, "MP3"],
  [/^vorbis/, "Vorbis"],
  [/^(ec-3|eac3)/, "E-AC-3"],
  [/^(ac-3|ac3)/, "AC-3"],
  [/^flac/, "FLAC"]
];

/** AV1 / VP9 / H.264 / AAC / Opus…; an unknown codec keeps its first part. */
export function codecName(codec: string | null): string {
  if (!hasCodec(codec)) return "";
  const c = (codec as string).toLowerCase();
  return CODECS.find(([re]) => re.test(c))?.[1] ?? c.split(".")[0].toUpperCase();
}

/** A combined row's codecs, e.g. "H.264 + AAC". An unknown audio codec shows as "?": yt-dlp
 * counts such a stream as having audio, but it may be silent. */
export function bothCodecs(f: FormatEntry): string {
  return [codecName(f.vcodec), f.acodec === null ? "?" : codecName(f.acodec)].filter(Boolean).join(" + ");
}

const resolution = (f: FormatEntry) =>
  f.height ? `${f.height}p${f.fps && f.fps > 30 ? Math.round(f.fps) : ""}` : (f.formatNote ?? "");

/** The card's short name for a choice, e.g. "1080p60 · VP9 + Opus". */
export function choiceLabel(sel: Selection, rows: FormatEntry[]): string {
  const chosen = chosenRows(sel, rows);
  if (chosen.length === 0) return "";
  if (chosen.length === 1 && tabOf(chosen[0]) === "audio") {
    const a = chosen[0];
    const rate = audioRate(a);
    return [codecName(a.acodec) || a.ext.toUpperCase(), rate ? `${Math.round(rate)}k` : ""].filter(Boolean).join(" ");
  }
  const video = chosen[0];
  const codecs =
    chosen.length === 2 ? [codecName(video.vcodec), codecName(chosen[1].acodec)].filter(Boolean).join(" + ") : bothCodecs(video);
  return [resolution(video), codecs].filter(Boolean).join(" · ");
}

/** The selection's total size; `approx` when any part is an estimate. Null when nothing is chosen
 *  or any part has no size at all: the other part alone would read as the whole. */
export function totalSize(sel: Selection, rows: FormatEntry[]): { bytes: number; approx: boolean } | null {
  const chosen = chosenRows(sel, rows);
  let bytes = 0;
  let approx = false;
  for (const r of chosen) {
    if (r.filesize !== null) bytes += r.filesize;
    else if (r.filesizeApprox !== null) {
      bytes += r.filesizeApprox;
      approx = true;
    } else return null;
  }
  return chosen.length > 0 ? { bytes, approx } : null;
}
