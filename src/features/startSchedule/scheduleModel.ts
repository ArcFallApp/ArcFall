// The start schedule's pure parts: times, day sets, what a waiting card and the panel say.
import type { Language } from "../../i18n/translations";
import type { GateView, StartSchedule } from "../../lib/ipc/types";
import { formatDuration, trTimeSuffix } from "../whenDone/timerModel";

type T = (key: string) => string;

export const ALL_DAYS = 0b111_1111;
const WEEKDAYS = 0b001_1111;
const WEEKEND = 0b110_0000;

export const DEFAULT_SCHEDULE: StartSchedule = {
  mode: "now",
  onceMin: 120,
  onceAt: null,
  startMin: 60,
  endMin: 420,
  days: ALL_DAYS,
  pauseAtEnd: true,
  trayHintShown: false
};

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 60 → "01:00". */
export function hm(min: number): string {
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

/** "1:5" → 65, "01:00" → 60; anything outside 00:00–23:59 → null. */
export function parseHm(text: string): number | null {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/** Monday = bit 0 … Sunday = bit 6. */
export function dayBit(d: Date): number {
  return 1 << ((d.getDay() + 6) % 7);
}

/** Two-letter day names, Monday first. */
export function dayName(index: number, t: T): string {
  return t(`schedule.day.${index}`);
}

export function daysPhrase(days: number, t: T): string {
  if (days === ALL_DAYS) return t("schedule.days.all");
  if (days === WEEKDAYS) return t("schedule.days.weekdays");
  if (days === WEEKEND) return t("schedule.days.weekend");
  const names: string[] = [];
  for (let i = 0; i < 7; i++) if (days & (1 << i)) names.push(dayName(i, t));
  return names.join(", ");
}

export type Hold = { kind: "wait" | "paused"; atMs: number | null } | null;

/** Why a card is not downloading because of the schedule, or null. */
export function holdOf(item: { id: string; status: string; paused?: boolean }, g: GateView): Hold {
  if (g.open) return null;
  if (g.schedulePaused.includes(item.id) && item.paused) return { kind: "paused", atMs: g.opensAtMs };
  if (item.status === "queued" && !g.startNow.includes(item.id)) return { kind: "wait", atMs: g.opensAtMs };
  return null;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "", "tomorrow " or "Wednesday ": what goes before the time. */
function dayPrefix(d: Date, nowMs: number, t: T): string {
  const now = new Date(nowMs);
  if (sameDay(d, now)) return "";
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (sameDay(d, next)) return `${t("schedule.tomorrow")} `;
  return `${t(`schedule.dayFull.${(d.getDay() + 6) % 7}`)} `;
}

/** "01:00'de" / "at 01:00", with "tomorrow" or the day's name first when it is not today. */
function atPhrase(ms: number, nowMs: number, lang: Language, t: T): string {
  const d = new Date(ms);
  const day = dayPrefix(d, nowMs, t);
  const time = hm(d.getHours() * 60 + d.getMinutes());
  return lang === "turkish" ? `${day}${time}'${trTimeSuffix(d.getHours(), d.getMinutes())}` : `${day}at ${time}`;
}

/** "Bekliyor · 01:00'de başlar" / "Duraklatıldı · Pt 01:00'de devam". */
export function holdText(h: NonNullable<Hold>, nowMs: number, lang: Language, t: T): string {
  if (h.atMs === null) return t(`schedule.hold.${h.kind}Bare`);
  return t(`schedule.hold.${h.kind}`).replace("{at}", atPhrase(h.atMs, nowMs, lang, t));
}

/** Rust's local "2026-12-29T02:00:00" as a local Date. */
function localDate(text: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null;
}

/** The panel's sentence for the "Başlangıç" column; null for "Hemen". */
export function startSentence(s: StartSchedule, g: GateView, nowMs: number, lang: Language, t: T): string | null {
  if (s.mode === "now") return null;
  if (s.mode === "once") {
    const at = s.onceAt ? localDate(s.onceAt) : null;
    if (!at) return null;
    const time = hm(at.getHours() * 60 + at.getMinutes());
    const suffix = trTimeSuffix(at.getHours(), at.getMinutes());
    const key = sameDay(at, new Date(nowMs)) ? "schedule.sentence.today" : "schedule.sentence.tomorrow";
    return t(key).replace("{time}", lang === "turkish" ? `${time}'${suffix}` : time);
  }
  const wait =
    !g.open && g.opensAtMs !== null
      ? t("schedule.sentence.wait").replace("{duration}", formatDuration(Math.max(1, Math.ceil((g.opensAtMs - nowMs) / 60_000)), t))
      : "";
  return t("schedule.sentence.daily")
    .replace("{days}", daysPhrase(s.days, t))
    .replace("{start}", hm(s.startMin))
    .replace("{end}", hm(s.endMin))
    .replace("{wait}", wait);
}

/** The 24-hour strip's highlighted pieces, in minutes 0..1440. */
export function stripSegments(startMin: number, endMin: number): Array<[number, number]> {
  return endMin > startMin
    ? [[startMin, endMin]]
    : [
        [startMin, 1440],
        [0, endMin]
      ];
}
