import { useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useDayDecor } from "../../features/decor/useDayDecor";
import { useDecorMoments, useOpeningPending } from "../../features/decor/useDecorMoments";
import type { GreetTone } from "../../features/decor/dayDecor";
import { useI18n } from "../../hooks/useI18n";
import { DecorIcon } from "./DecorIcons";
import { formatDecorText } from "./decorText";

const TONE: Record<GreetTone, string> = { warm: "#d9d3cb", muted: "#c4beb5", grey: "#a39e97" };

/**
 * A quiet line in the middle of the view-buttons row on a special day. It never takes a click
 * and hides in a window too narrow to hold it beside the buttons. The parent row must be `relative`.
 */
export function GreetingLine() {
  const decor = useDayDecor();
  const { t } = useI18n();
  const greeting = decor?.greeting;
  // The 29 October / 23 April opening comes first; the greeting follows it.
  const opening = useDecorMoments(s => s.opening);
  const pending = useOpeningPending(!!decor?.opening);
  // 10 November 09.05: the line fades for the minute and comes back after the window does.
  const standstill = useDecorMoments(s => s.standstill);
  const wasStill = useRef(false);
  if (standstill) wasStill.current = true;
  // New Year's Eve: the last ten seconds, then the greeting comes in anew (NewYearClock).
  const countdown = useDecorMoments(s => s.countdown);
  const newYear = useDecorMoments(s => s.newYear);
  if (!decor || !greeting || opening || pending) return null;
  const counting = countdown !== null && decor.day === "newYear";
  const [before, after = ""] = t("decor.newYear.countdown").split("{n}");
  return (
    <motion.div
      key={newYear && decor.day === "newYear" ? `newYear-${newYear.at}` : decor.day}
      data-greeting
      data-standstill={standstill || undefined}
      initial={decor.motion ? { opacity: 0 } : false}
      animate={{ opacity: standstill ? 0 : 1 }}
      transition={
        standstill
          ? { duration: 4, ease: "easeInOut" }
          : wasStill.current
            ? { duration: 3, delay: 4, ease: "easeInOut" }
            : newYear && decor.day === "newYear"
              ? { duration: 1.2, delay: 0.5, ease: "easeOut" }
              : { duration: 1.2, ease: "easeOut" }
      }
      className="hidden min-[1080px]:flex absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 items-center gap-[9px] whitespace-nowrap pointer-events-none"
      style={{ font: "500 13.5px Inter, 'Segoe UI', system-ui, sans-serif", letterSpacing: ".02em", color: TONE[greeting.tone] }}
    >
      {greeting.icon && <DecorIcon icon={greeting.icon} />}
      {counting ? (
        <span>
          {before}
          <span
            data-countdown-n
            style={{
              display: "inline-grid",
              color: "#e0b85a",
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
              minWidth: "1.3em",
              textAlign: "center"
            }}
          >
            <AnimatePresence initial={false}>
              <motion.span
                key={countdown}
                style={{ gridArea: "1 / 1" }}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.25 }}
              >
                {countdown}
              </motion.span>
            </AnimatePresence>
          </span>
          {after}
        </span>
      ) : (
        <span>{formatDecorText(t, greeting.text)}</span>
      )}
    </motion.div>
  );
}
