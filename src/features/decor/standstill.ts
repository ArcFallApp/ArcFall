/** 10 November: the minute of silence, 09.05:00–09.06:00 local time. Pure. */
export type StandstillState = { phase: "before"; inMs: number } | { phase: "during"; leftMs: number } | { phase: "after" };

export function standstillState(now: Date): StandstillState {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5, 0, 0).getTime();
  const end = start + 60_000;
  const t = now.getTime();
  if (t < start) return { phase: "before", inMs: start - t };
  if (t < end) return { phase: "during", leftMs: end - t };
  return { phase: "after" };
}
