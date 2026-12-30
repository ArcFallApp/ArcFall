/**
 * When the 29 October / 23 April opening plays: once a day, the first time Türük is on screen
 * (at launch, or later that session when the queue empties) and motion allowed. Pure apart from the small localStorage marker that remembers the day.
 */
export const OPENING_SEEN_KEY = "arcfall.openingSeen";

export type OpeningKind = "oct29" | "apr23";

export function readOpeningSeen(): string | null {
  try {
    return localStorage.getItem(OPENING_SEEN_KEY);
  } catch {
    return null;
  }
}

/** False when storage is unavailable: the caller then does not play (it could replay every launch). */
export function markOpeningSeen(dateKey: string): boolean {
  try {
    localStorage.setItem(OPENING_SEEN_KEY, dateKey);
    return true;
  } catch {
    return false;
  }
}

export interface OpeningInput {
  opening: OpeningKind | null;
  motion: boolean;
  dateKey: string;
  seen: string | null;
  heroShown: boolean;
  focused: boolean;
  whatsNewOpen: boolean;
}

export function openingDue(o: OpeningInput): "play" | "wait" | "never" {
  if (!o.opening || !o.motion || o.seen === o.dateKey || !o.heroShown) return "never";
  if (!o.focused || o.whatsNewOpen) return "wait";
  return "play";
}
