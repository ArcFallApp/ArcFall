import { releaseNotesSchema, type LocalizedNotes, type ReleaseNotes } from "../whatsNew/whatsNewModel";

// Pure helpers for the "new version" window.

export const HIGHLIGHT_LIMIT = 3;
const MB = 1024 * 1024;
const RATE_WINDOW_MS = 5000;

/** The release's notes, if they parse and belong to `version`; otherwise the window shows none. */
export const toNotes = (raw: unknown, version: string): ReleaseNotes | null => {
  const parsed = releaseNotesSchema.safeParse(raw);
  return parsed.success && parsed.data.version === version ? parsed.data : null;
};

export const topHighlights = (notes: LocalizedNotes, max = HIGHLIGHT_LIMIT) => notes.highlights.slice(0, max);

/** "21,4 MB" in Turkish, "21.4 MB" in English. */
export const formatMb = (bytes: number, lang: "english" | "turkish"): string => {
  const text = (bytes / MB).toFixed(1);
  return `${lang === "turkish" ? text.replace(".", ",") : text} MB`;
};

export type ProgressSample = { t: number; received: number };

/** Seconds left at the speed of the last five seconds; null until there is a speed. */
export const remainingSeconds = (samples: ProgressSample[], total: number): number | null => {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1];
  const first = samples.find(s => s.t >= last.t - RATE_WINDOW_MS) ?? samples[0];
  const seconds = (last.t - first.t) / 1000;
  const rate = seconds > 0 ? (last.received - first.received) / seconds : 0;
  if (rate <= 0) return null;
  return Math.round(Math.max(0, total - last.received) / rate);
};
