/** Time text in the parts window: "75", "1:15", "1:02:03", a fraction on the last part. */
export function parseTime(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(:\d+){0,2}(\.\d+)?$/.test(t)) return null;
  const parts = t.split(":");
  let sec = 0;
  for (let i = 0; i < parts.length; i++) {
    const v = Number(parts[i]);
    if (i > 0 && v >= 60) return null;
    sec = sec * 60 + v;
  }
  return sec;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** m:ss under an hour, h:mm:ss from an hour (whole seconds). */
export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

export type RangeRow = { start: string; end: string };
export type RangeCheck =
  | { kind: "empty" }
  | { kind: "ok"; start: number; end: number | null }
  | { kind: "bad"; reason: "start" | "end" | "order" | "beyond" };

/** A blank start is 0, a blank end is "to the video's end"; a known length bounds both. */
export function checkRange(row: RangeRow, durationSec: number | null): RangeCheck {
  const startText = row.start.trim();
  const endText = row.end.trim();
  if (!startText && !endText) return { kind: "empty" };
  const start = startText ? parseTime(startText) : 0;
  if (start === null) return { kind: "bad", reason: "start" };
  const end = endText ? parseTime(endText) : null;
  if (endText && end === null) return { kind: "bad", reason: "end" };
  if (end !== null && end <= start) return { kind: "bad", reason: "order" };
  if (durationSec !== null && (start >= durationSec || (end !== null && end > durationSec)))
    return { kind: "bad", reason: "beyond" };
  return { kind: "ok", start, end };
}
