import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useDayDecor } from "../../features/decor/useDayDecor";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { standstillState } from "../../features/decor/standstill";
import { useI18n } from "../../hooks/useI18n";

/** How long the window takes to come back after the minute (the veil's 1 s delay + 5 s fade). */
const BACK_MS = 6000;

interface Place {
  background: string;
  words: { left: number; top: number };
}

/** Where the veil opens and the words stand: around Türük and in place of the buttons under it
 * when the empty screen shows; a plain veil and the window's middle otherwise. */
function measurePlace(): Place {
  const hero = document.querySelector("[data-turuk]")?.getBoundingClientRect();
  const quiet = document.querySelector("[data-hero-quiet]")?.getBoundingClientRect();
  if (!hero || !quiet) {
    return { background: "rgba(6,6,7,.55)", words: { left: window.innerWidth / 2, top: window.innerHeight / 2 } };
  }
  const cx = hero.left + hero.width / 2;
  const cy = hero.top + hero.height / 2;
  return {
    background: `radial-gradient(ellipse ${hero.width * 0.85}px ${hero.height * 1.25}px at ${cx}px ${cy}px, rgba(6,6,7,.05), rgba(6,6,7,.30) 55%, rgba(6,6,7,.70) 100%)`,
    words: { left: quiet.left + quiet.width / 2, top: quiet.top + quiet.height / 2 }
  };
}

/**
 * 10 November, 09.05: if the app is open, one minute of silence. The window dims, Türük's
 * surroundings stay lit, the buttons under it give way to "09.05 · Saygı duruşu"; then all comes
 * back. Never takes a click, no sound.
 */
export function Standstill() {
  const decor = useDayDecor();
  const { t } = useI18n();
  const today = decor?.day === "nov10" && decor.moments ? decor.dateKey : null;
  const [until, setUntil] = useState<number | null>(null); // Date.now() at which the minute ends
  const [place, setPlace] = useState<Place | null>(null);
  const [lit, setLit] = useState(false);
  const [tick, setTick] = useState(0);
  const setStandstill = useDecorMoments(s => s.setStandstill);

  // When the minute starts: a timer to 09.05, renewed when the window comes back (sleep stops timers).
  useEffect(() => {
    if (!today) return;
    const check = () => setTick(n => n + 1);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [today]);

  useEffect(() => {
    if (!today || until !== null) return;
    const s = standstillState(new Date());
    if (s.phase === "during") {
      setUntil(Date.now() + s.leftMs);
      return;
    }
    if (s.phase === "after") return;
    const timer = setTimeout(() => setTick(n => n + 1), s.inMs);
    return () => clearTimeout(timer);
  }, [today, until, tick]);

  // Development: start one now.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __decorStandstill?: (ms?: number) => void };
    w.__decorStandstill = (ms = 60_000) => setUntil(Date.now() + ms);
    return () => {
      delete w.__decorStandstill;
    };
  }, []);

  // The minute itself, then the way back.
  useEffect(() => {
    if (until === null) return;
    setPlace(measurePlace());
    setStandstill(true);
    const timers = [
      setTimeout(() => setLit(true), 20),
      setTimeout(() => {
        setLit(false);
        setStandstill(false);
      }, Math.max(0, until - Date.now())),
      setTimeout(() => {
        setPlace(null);
        setUntil(null);
      }, Math.max(0, until - Date.now()) + BACK_MS)
    ];
    return () => timers.forEach(clearTimeout);
  }, [until, setStandstill]);

  // The window resized, or the queue emptied and Türük showed (or filled and it left): measure again.
  // A cheap poll covers what no event tells; it runs only through the minute and the way back.
  useEffect(() => {
    if (until === null) return;
    const remeasure = () =>
      setPlace(prev => {
        if (!prev) return prev;
        const next = measurePlace();
        const same =
          next.background === prev.background && next.words.left === prev.words.left && next.words.top === prev.words.top;
        return same ? prev : next;
      });
    window.addEventListener("resize", remeasure);
    const poll = setInterval(remeasure, 500);
    return () => {
      window.removeEventListener("resize", remeasure);
      clearInterval(poll);
    };
  }, [until]);

  // Decorations switched off or the day over mid-minute: everything back at once.
  useEffect(() => {
    if (today || until === null) return;
    setUntil(null);
    setPlace(null);
    setLit(false);
    setStandstill(false);
  }, [today, until, setStandstill]);
  useEffect(() => () => useDecorMoments.getState().setStandstill(false), []);

  if (!place || !today) return null;
  return createPortal(
    <>
      <div
        data-standstill-veil
        aria-hidden="true"
        className="fixed inset-0 z-[9000]"
        style={{
          pointerEvents: "none",
          background: place.background,
          opacity: lit ? 1 : 0,
          transition: lit ? "opacity 4s ease" : "opacity 5s ease 1s"
        }}
      />
      <div
        aria-hidden="true"
        className="fixed z-[9001] whitespace-nowrap text-center"
        style={{
          left: place.words.left,
          top: place.words.top,
          transform: "translate(-50%,-50%)",
          pointerEvents: "none",
          font: "500 15px Inter, 'Segoe UI', system-ui, sans-serif",
          letterSpacing: ".08em",
          color: "#c9c3ba",
          opacity: lit ? 1 : 0,
          transition: lit ? "opacity 4s ease 1.5s" : "opacity 2.5s ease"
        }}
      >
        {t("decor.nov10.standstillTime")}
        <span style={{ opacity: 0.55, margin: "0 .5em" }}>·</span>
        {t("decor.nov10.standstill")}
      </div>
    </>,
    document.body
  );
}
