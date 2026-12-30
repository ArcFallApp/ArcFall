import { useEffect, useRef, useState } from "react";
import { dateKeyOf, todayFor, useDayDecor } from "../../features/decor/useDayDecor";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { newYearClock, newYearMidnight } from "../../features/decor/newYearClock";

/**
 * New Year's Eve: counts the year's last ten seconds into the greeting line and, at midnight,
 * marks the new year's moment (Türük's burst and beam). Draws nothing. Only when this run saw
 * the countdown: a launch or a wake after midnight fires nothing. Reduce motion: none of it.
 */
export function NewYearClock() {
  const decor = useDayDecor();
  const active = decor?.day === "newYear" && decor.motion && decor.moments;
  const setCountdown = useDecorMoments(s => s.setCountdown);
  const fireNewYear = useDecorMoments(s => s.fireNewYear);
  // Development: a midnight "lead" seconds from now (window.__decorNewYear).
  const [devMidnight, setDevMidnight] = useState<number | null>(null);
  // Per midnight: the countdown was seen / the moment fired (kept across the day's change at 00.00).
  const seen = useRef<{ at: number; counted: boolean; fired: boolean } | null>(null);

  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      clearTimeout(timer);
      const now = todayFor(new Date());
      const midnight = devMidnight ?? newYearMidnight(now);
      if (midnight == null) {
        setCountdown(null);
        return;
      }
      if (seen.current?.at !== midnight) seen.current = { at: midnight, counted: false, fired: false };
      const s = newYearClock(now.getTime(), midnight);
      if (s.phase === "before") {
        setCountdown(null);
        // At most a minute per wait: a timer delayed by a suspend still finds the countdown.
        timer = setTimeout(step, Math.min(s.inMs, 60_000));
      } else if (s.phase === "countdown") {
        seen.current.counted = true;
        setCountdown(s.n);
        timer = setTimeout(step, s.nextMs);
      } else {
        setCountdown(null);
        if (s.phase === "midnight" && seen.current.counted && !seen.current.fired) {
          seen.current.fired = true;
          // A dev midnight sits inside the chosen day; it stands for the next day's start, as the real one.
          const m = new Date(midnight);
          const day = devMidnight == null ? m : new Date(m.getFullYear(), m.getMonth(), m.getDate() + 1);
          fireNewYear(midnight, dateKeyOf(day));
        }
      }
    };
    step();
    const onVisible = () => {
      if (document.visibilityState !== "hidden") step();
    };
    window.addEventListener("focus", step);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", step);
      document.removeEventListener("visibilitychange", onVisible);
      setCountdown(null);
    };
  }, [active, devMidnight, setCountdown, fireNewYear]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __decorNewYear?: (leadSec?: number) => void };
    w.__decorNewYear = (leadSec = 12) => setDevMidnight(todayFor(new Date()).getTime() + leadSec * 1000);
    return () => {
      delete w.__decorNewYear;
    };
  }, []);

  return null;
}
