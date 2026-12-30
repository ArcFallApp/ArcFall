import { useEffect, useMemo, useState } from "react";
import { useSystemReducedMotion } from "../../hooks/useSystemReducedMotion";
import { selectApp, useSettingsStore } from "../settings/useSettingsStore";
import type { AppSettings } from "../../lib/ipc/types";
import { dayDecor, seasonDecor, type DayDecor } from "./dayDecor";

const DEV_KEY = "arcfall.decorDate";
const DEV_EVENT = "arcfall:decor-date";

/** "YYYY-MM-DD" → [y, m, d] when it is a real calendar date. */
function parseDevDate(s: string | null): [number, number, number] | null {
  const m = s ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(y, mo - 1, d);
  if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) return null;
  return [y, mo, d];
}

function readDevDate(): string | null {
  try {
    return localStorage.getItem(DEV_KEY);
  } catch {
    return null;
  }
}

/** Today as the decorations see it. Development builds only: a date picked with
 * `window.__decorDate("YYYY-MM-DD")` replaces the day (the time is kept). Release builds never read it. */
export function todayFor(now: Date): Date {
  if (!import.meta.env.DEV) return now;
  const picked = parseDevDate(readDevDate());
  if (!picked) return now;
  const out = new Date(now.getTime());
  out.setFullYear(picked[0], picked[1] - 1, picked[2]);
  return out;
}

export function msUntilNextMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as { __decorDate: (s: string | null) => void }).__decorDate = (s) => {
    try {
      if (s) localStorage.setItem(DEV_KEY, s);
      else localStorage.removeItem(DEV_KEY);
    } catch {
      /* storage unavailable */
    }
    window.dispatchEvent(new Event(DEV_EVENT));
  };
}

const dayKeyOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Today's date; renews at local midnight and when the window comes back (the clock may have
 * jumped during sleep, when timers do not run). A once-a-minute check covers a wake with the
 * window visible but unfocused, where neither event comes. */
export function useToday(): Date {
  const [today, setToday] = useState(() => todayFor(new Date()));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const now = new Date();
      const next = todayFor(now);
      // Same day → keep the old object so readers do not re-render every focus.
      setToday(prev => (dayKeyOf(prev) === dayKeyOf(next) ? prev : next));
      clearTimeout(timer);
      timer = setTimeout(refresh, msUntilNextMidnight(now) + 50);
    };
    refresh();
    const poll = setInterval(refresh, 60_000);
    const onVisible = () => {
      if (document.visibilityState !== "hidden") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    window.addEventListener(DEV_EVENT, refresh);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(DEV_EVENT, refresh);
    };
  }, []);

  return today;
}

/** The decoration settings under the main switch (Ayarlar > Uygulama, Advanced). */
export type DecorPrefs = Pick<
  AppSettings,
  "decorSnowfall" | "decorTurukSnow" | "decorUrlSnow" | "decorSpecialDays" | "decorMoments" | "decorDoneSpark"
>;
export const DECOR_PREFS_ON: DecorPrefs = {
  decorSnowfall: true,
  decorTurukSnow: true,
  decorUrlSnow: "melt",
  decorSpecialDays: true,
  decorMoments: true,
  decorDoneSpark: true
};

/** dateKey: the local day this was computed for, "YYYY-MM-DD" — the one date every reader uses.
 * The rest is what each decoration's own setting leaves of the day: snowfall (falling snow, landing
 * flakes, the snowman), turukSnow, urlSnow ("melt" | "still"; null = none), moments (the openings,
 * the 10 November minute, the New Year countdown and 00.00), doneSpark (the finish sparkle). */
export type EffectiveDecor = DayDecor & {
  motion: boolean;
  dateKey: string;
  snowfall: boolean;
  turukSnow: boolean;
  urlSnow: "melt" | "still" | null;
  moments: boolean;
  doneSpark: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");
export const dateKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Today after the decoration settings (the main switch is the caller's: off → no decor at all).
 * Special days off → an ordinary day of the season; moments off → no opening. No motion stops the
 * line and the beam. */
export function effectiveDecor(today: Date, prefs: DecorPrefs, motion: boolean): EffectiveDecor {
  const day = prefs.decorSpecialDays ? dayDecor(today) : seasonDecor(today);
  const base = motion ? day : { ...day, line: { ...day.line, flowing: false }, beamMs: null };
  return {
    ...base,
    opening: prefs.decorMoments ? base.opening : null,
    motion,
    dateKey: dateKeyOf(today),
    snowfall: base.snow && prefs.decorSnowfall,
    turukSnow: base.snow && prefs.decorTurukSnow,
    urlSnow: base.snow && prefs.decorUrlSnow !== "off" ? prefs.decorUrlSnow : null,
    moments: prefs.decorMoments,
    doneSpark: prefs.decorDoneSpark
  };
}

/** What today wears after the settings: null before they load or when decorations are off
 * (the master switch). Reduce motion (the app's or the system's) stops the line and the beam. */
export function useDayDecor(): EffectiveDecor | null {
  const app = useSettingsStore(selectApp);
  const systemReduced = useSystemReducedMotion();
  const today = useToday();
  const on = !!app && app.decorations;
  const motion = on && !app.reduceMotion && !systemReduced;
  // A field missing (a partial settings object) counts as its default, on.
  const snowfall = app?.decorSnowfall ?? true;
  const turukSnow = app?.decorTurukSnow ?? true;
  const urlSnow = app?.decorUrlSnow ?? "melt";
  const specialDays = app?.decorSpecialDays ?? true;
  const moments = app?.decorMoments ?? true;
  const doneSpark = app?.decorDoneSpark ?? true;
  // One object per day and setting, so readers can depend on it in effects.
  return useMemo(() => {
    if (!on) return null;
    const prefs: DecorPrefs = {
      decorSnowfall: snowfall,
      decorTurukSnow: turukSnow,
      decorUrlSnow: urlSnow,
      decorSpecialDays: specialDays,
      decorMoments: moments,
      decorDoneSpark: doneSpark
    };
    return effectiveDecor(today, prefs, motion);
  }, [on, motion, today, snowfall, turukSnow, urlSnow, specialDays, moments, doneSpark]);
}
