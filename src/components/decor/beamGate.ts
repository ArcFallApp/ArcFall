/**
 * When the beam may cross Türük. Lives as long as the app is open (module state), so the queue
 * filling and emptying (Türük shown again) does not replay it: once by itself per day, then only
 * on hover, never two passes closer than BEAM_GAP_MS. Every pass goes through here — a later one
 * too (part d: the 00:00 New Year pass must take a slot, not draw the beam on its own).
 */
export const BEAM_GAP_MS = 10_000;

let lastAt = -Infinity;
let autoDay: string | null = null;

export function takeAutoBeam(dayKey: string, now: number): boolean {
  if (autoDay === dayKey) return false;
  // A pass just played (a hover): that was the day's pass; a later showing must not replay it.
  autoDay = dayKey;
  if (now - lastAt < BEAM_GAP_MS) return false;
  lastAt = now;
  return true;
}

export function takeHoverBeam(now: number): boolean {
  if (now - lastAt < BEAM_GAP_MS) return false;
  lastAt = now;
  return true;
}

export function resetBeamGate(): void {
  lastAt = -Infinity;
  autoDay = null;
}
