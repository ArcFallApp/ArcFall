// The top-bar timer's pure parts: what the stopwatch says and how.
import type { Language } from "../../i18n/translations";
import { MAX_TIMER_MINUTES } from "../../lib/ipc/types";

type T = (key: string) => string;

/** "When downloads finish", or a length in minutes counted from the moment it is picked. */
export type TimerWhen = { kind: "queue" } | { kind: "minutes"; minutes: number };

export const PRESET_MINUTES = [15, 30, 60, 120] as const;

/** Whole minutes 1..1440 typed in the panel's box, else null. */
export function parseMinutes(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const minutes = Number(trimmed);
  return minutes >= 1 && minutes <= MAX_TIMER_MINUTES ? minutes : null;
}

export type Readout = { kind: "clock"; text: string } | { kind: "minutes"; value: number } | { kind: "seconds"; value: number };

const pad2 = (n: number) => String(n).padStart(2, "0");

/** What the stopwatch shows: seconds during the 60 s countdown (its first second still "1 dk"), else the time left on a timed
 *  timer (minutes rounded up, an hour and over as h:mm); null for nothing. */
export function readout(s: { deadlineMs: number | null; remaining: number | null }, nowMs: number): Readout | null {
  if (s.remaining !== null) {
    if (s.remaining <= 0) return null;
    // A full minute still reads "1 dk": the next second is "59 sn".
    return s.remaining >= 60 ? { kind: "minutes", value: 1 } : { kind: "seconds", value: s.remaining };
  }
  if (s.deadlineMs === null) return null;
  const minutes = Math.max(1, Math.ceil((s.deadlineMs - nowMs) / 60_000));
  if (minutes >= 60) return { kind: "clock", text: `${Math.floor(minutes / 60)}:${pad2(minutes % 60)}` };
  return { kind: "minutes", value: minutes };
}

export function formatReadout(r: Readout, t: T): string {
  if (r.kind === "clock") return r.text;
  return `${r.value} ${t(r.kind === "minutes" ? "timer.unit.min" : "timer.unit.sec")}`;
}

/** The panel's sentence: "45 dk", "1 sa 59 dk", "2 sa". */
export function formatDuration(minutes: number, t: T): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} ${t("timer.unit.min")}`;
  return m === 0 ? `${h} ${t("timer.unit.hour")}` : `${h} ${t("timer.unit.hour")} ${m} ${t("timer.unit.min")}`;
}

// The locative after the last spoken number: "bir"de, "üç"te, "altı"da, "kırk"ta…
const ONES: Record<number, "de" | "da" | "te" | "ta"> = { 1: "de", 2: "de", 3: "te", 4: "te", 5: "te", 6: "da", 7: "de", 8: "de", 9: "da" };
const TENS: Record<number, "de" | "da" | "te" | "ta"> = { 1: "da", 2: "de", 3: "da", 4: "ta", 5: "de" };

/** "21:32'de", "21:30'da", "21:40'ta": the clock is read out, the suffix follows its last number. */
export function trTimeSuffix(hour: number, minute: number): "de" | "da" | "te" | "ta" {
  const n = minute !== 0 ? minute : hour;
  if (n % 10 !== 0) return ONES[n % 10];
  if (n !== 0) return TENS[n / 10];
  return "da"; // sıfır
}

/** "21:32'de" / "at 9:32 PM" for the tooltip. */
export function atTime(ms: number, lang: Language, t: T): string {
  const date = new Date(ms);
  if (lang === "turkish") {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}'${trTimeSuffix(date.getHours(), date.getMinutes())}`;
  }
  // ICU puts a narrow no-break space before AM/PM.
  const time = date.toLocaleTimeString(t("common.dateLocale"), { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");
  return `at ${time}`;
}

/** "21:32" for the panel's sentence. */
export function clockTime(ms: number, t: T): string {
  return new Date(ms).toLocaleTimeString(t("common.dateLocale"), { hour: "2-digit", minute: "2-digit" }).replace(/\s/g, " ");
}
