import { useEffect, useRef, useState } from "react";
import { useDayDecor } from "../../../features/decor/useDayDecor";
import { useDecorMoments } from "../../../features/decor/useDecorMoments";
import { OPENING_SEEN_KEY, markOpeningSeen, openingDue, readOpeningSeen } from "../../../features/decor/openingRule";
import { useWhatsNewStore } from "../../../features/whatsNew/useWhatsNewStore";

/** How long the opening waits for What's New's startup check (it may open a window over Türük). */
const WHATS_NEW_GRACE_MS = 3000;

/**
 * Decides once per launch whether the day's opening plays: with Türük on screen, the window
 * focused and What's New out of the way. Türük off screen at launch (a full queue) holds the
 * decision until it shows; if it never does, the day stays unmarked for the next launch.
 */
export function useOpeningTrigger(heroShown: boolean): void {
  const decor = useDayDecor();
  const whatsNewOpen = useWhatsNewStore(s => s.open);
  const startupDone = useWhatsNewStore(s => s.startupDone);
  const [graceOver, setGraceOver] = useState(false);
  const [tick, setTick] = useState(0);
  const decided = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setGraceOver(true), WHATS_NEW_GRACE_MS);
    const onFocus = () => setTick(n => n + 1);
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(t);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __decorOpening?: () => void };
    w.__decorOpening = () => {
      try {
        localStorage.removeItem(OPENING_SEEN_KEY);
      } catch {
        /* storage unavailable */
      }
      decided.current = false;
      useDecorMoments.setState({ openingDecided: false, openingAwaitsHero: false });
      setTick(n => n + 1);
    };
    return () => {
      delete w.__decorOpening;
    };
  }, []);

  // Türük leaving the screen (the queue filled, another view) ends a running opening at once.
  useEffect(() => {
    if (!heroShown && useDecorMoments.getState().opening) useDecorMoments.getState().setOpening(null);
  }, [heroShown]);

  useEffect(() => {
    if (decided.current || !decor) return;
    const input = {
      opening: decor.opening,
      motion: decor.motion,
      dateKey: decor.dateKey,
      seen: readOpeningSeen(),
      heroShown,
      focused: document.hasFocus(),
      whatsNewOpen: whatsNewOpen || (!startupDone && !graceOver)
    };
    // Türük off screen, the opening otherwise possible: the cards' screen goes on (the greeting
    // shows), Türük's pieces wait, and the opening plays when Türük shows.
    if (!heroShown && openingDue({ ...input, heroShown: true }) !== "never") {
      useDecorMoments.setState({ openingDecided: true, openingAwaitsHero: true });
      return;
    }
    const due = openingDue(input);
    if (due === "wait") return;
    decided.current = true;
    // One update: the pieces waiting for the decision never see "decided" without the opening.
    if (due === "play" && decor.opening && markOpeningSeen(decor.dateKey)) {
      useDecorMoments.setState({
        openingDecided: true,
        openingAwaitsHero: false,
        opening: { kind: decor.opening, heroHidden: false, quietHidden: true, quick: false }
      });
    } else {
      useDecorMoments.setState({ openingDecided: true, openingAwaitsHero: false });
    }
  }, [decor, heroShown, whatsNewOpen, startupDone, graceOver, tick]);
}
