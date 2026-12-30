/**
 * New Year's Eve: where the clock stands against midnight. Pure; NewYearClock reads it.
 * The last ten seconds are counted; midnight "lasts" five seconds, so a late timer (a busy
 * frame) still fires it but a wake from sleep long after does not.
 */

export type NewYearPhase =
  | { phase: "before"; inMs: number }
  | { phase: "countdown"; n: number; nextMs: number }
  | { phase: "midnight" }
  | { phase: "after" };

const COUNT_MS = 10_000;
const MIDNIGHT_MS = 5_000;

/** The New Year's midnight seen from 31 December (the coming one) or 1 January (the one just passed). */
export function newYearMidnight(now: Date): number | null {
  const m = now.getMonth();
  const d = now.getDate();
  if (m === 11 && d === 31) return new Date(now.getFullYear() + 1, 0, 1).getTime();
  if (m === 0 && d === 1) return new Date(now.getFullYear(), 0, 1).getTime();
  return null;
}

export function newYearClock(now: number, midnight: number): NewYearPhase {
  const left = midnight - now;
  if (left > COUNT_MS) return { phase: "before", inMs: left - COUNT_MS };
  if (left > 0) {
    const n = Math.ceil(left / 1000);
    return { phase: "countdown", n, nextMs: left - (n - 1) * 1000 };
  }
  if (-left < MIDNIGHT_MS) return { phase: "midnight" };
  return { phase: "after" };
}
