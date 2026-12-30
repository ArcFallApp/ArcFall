import { z } from "zod";

// Release notes for the "What's new" window: one JSON file per version under releases/, bundled at
// build time. The rules below decide which notes show when.

export const highlightIconSchema = z.enum([
  "bolt",
  "download",
  "package-check",
  "home",
  "star",
  "shield",
  "sparkles",
  "wrench"
]);
export type HighlightIcon = z.infer<typeof highlightIconSchema>;

const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

const localizedNotesSchema = z.object({
  title: z.string().min(1),
  intro: z.string().min(1),
  highlights: z
    .array(z.object({ icon: highlightIconSchema, title: z.string().min(1), text: z.string().min(1) }))
    .min(1),
  fixes: z.array(z.string().min(1)).default([])
});
export type LocalizedNotes = z.infer<typeof localizedNotesSchema>;

export const releaseNotesSchema = z.object({
  version: z.string().regex(PLAIN_VERSION),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tr: localizedNotesSchema,
  en: localizedNotesSchema
});
export type ReleaseNotes = z.infer<typeof releaseNotesSchema>;

export const HIGHLIGHT_CARD_LIMIT = 4;

export const isPlainVersion = (version: string): boolean => PLAIN_VERSION.test(version);

/** Part by part, numerically: "1.10.0" is newer than "1.9.0". */
export const compareVersions = (a: string, b: string): number => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const newestFirst = (notes: ReleaseNotes[]) => [...notes].sort((x, y) => compareVersions(y.version, x.version));

/** Every note up to and including `current`, newest first. */
export const notesUpTo = (current: string, all: ReleaseNotes[]): ReleaseNotes[] =>
  newestFirst(all.filter((n) => compareVersions(n.version, current) <= 0));

/**
 * What to show at startup. First run (nothing stored): nothing, remember `current`. Stored version
 * the same or newer (downgrade): nothing, leave it. Otherwise the notes between the two, newest
 * first — but only if `current` has notes of its own; without them nothing shows, `current` is
 * still remembered.
 */
export const startupDecision = (
  seen: string | null,
  current: string,
  all: ReleaseNotes[]
): { show: ReleaseNotes[]; markSeen: boolean } => {
  if (seen === null) return { show: [], markSeen: true };
  if (compareVersions(seen, current) >= 0) return { show: [], markSeen: false };
  const range = notesUpTo(current, all).filter((n) => compareVersions(n.version, seen) > 0);
  if (!range.some((n) => compareVersions(n.version, current) === 0)) return { show: [], markSeen: true };
  return { show: range, markSeen: true };
};

/** The first four highlights become cards; the rest go to the folded "More" list. */
export const splitHighlights = <T>(items: T[]): { cards: T[]; more: T[] } => ({
  cards: items.slice(0, HIGHLIGHT_CARD_LIMIT),
  more: items.slice(HIGHLIGHT_CARD_LIMIT)
});
