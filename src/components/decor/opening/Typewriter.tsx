import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { OPENING_FONT } from "./openingFont";
import { typeSchedule } from "./typeSchedule";

export const OPENING_INK = "#efe9df";
const BLINK_MS = 530;
const CURSOR_FADE_MS = 160;

interface Props {
  lines: readonly string[];
  size: number;
  lineGap: number;
  /** Width of a string in the typewriter face; defaults to a canvas measure. */
  measure?: (s: string) => number;
  onDone: () => void;
}

export function canvasMeasure(size: number): (s: string) => number {
  const g = document.createElement("canvas").getContext("2d");
  if (!g) return s => s.length * 0.6 * size;
  g.font = `${size}px ${OPENING_FONT}`;
  return s => g.measureText(s).width;
}

/** The opening words typed key by key with a blinking cursor; each line centred in the box. */
export function Typewriter({ lines, size, lineGap, measure, onDone }: Props) {
  const layout = useMemo(() => {
    const m = measure ?? canvasMeasure(size);
    const schedule = typeSchedule(lines);
    const widths = lines.map(l => m(l));
    const width = Math.max(...widths);
    // x of each key's left edge, and where the cursor stands after it
    const xs = schedule.chars.map(c => {
      const before = [...lines[c.line]].slice(0, c.index).reduce((s, ch) => s + m(ch), 0);
      return (width - widths[c.line]) / 2 + before;
    });
    const after = schedule.chars.map((c, i) => xs[i] + m(c.ch));
    const lineStart = widths.map(w => (width - w) / 2);
    return { schedule, width, xs, after, lineStart };
  }, [lines, size, measure]);

  const [shown, setShown] = useState(0);
  const [cursorLine, setCursorLine] = useState(0);
  const [blinkOn, setBlinkOn] = useState(true);
  const [cursorGone, setCursorGone] = useState(false);

  useEffect(() => {
    const { schedule } = layout;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const blink = setInterval(() => setBlinkOn(b => !b), BLINK_MS);
    schedule.chars.forEach((c, i) =>
      timers.push(setTimeout(() => {
        setShown(i + 1);
        setBlinkOn(true); // the cursor stays lit while keys are struck
      }, c.at))
    );
    schedule.cursorMoves.forEach(mv => timers.push(setTimeout(() => setCursorLine(mv.line), mv.at)));
    timers.push(setTimeout(() => {
      clearInterval(blink);
      setCursorGone(true);
    }, schedule.endAt));
    timers.push(setTimeout(onDone, schedule.endAt + CURSOR_FADE_MS));
    return () => {
      timers.forEach(clearTimeout);
      clearInterval(blink);
    };
    // onDone is read once per run: a new parent closure must not restart the typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  const { schedule, width, xs, after, lineStart } = layout;
  const last = shown > 0 ? schedule.chars[shown - 1] : null;
  const cursorX = last && last.line === cursorLine ? after[shown - 1] : lineStart[cursorLine];
  const height = (lines.length - 1) * lineGap + size;

  return (
    <div
      aria-hidden="true"
      className="relative"
      style={{ width, height, pointerEvents: "none", font: `${size}px ${OPENING_FONT}, monospace`, color: OPENING_INK, whiteSpace: "pre" }}
    >
      {schedule.chars.slice(0, shown).map((c, i) => (
        <motion.span
          key={i}
          data-ch
          className="absolute"
          style={{ left: xs[i], top: c.line * lineGap, rotate: c.rot, lineHeight: `${size}px` }}
          initial={{ opacity: 0, y: c.dy - 1.5 }}
          animate={{ opacity: c.op, y: c.dy }}
          transition={{ opacity: { duration: 0.09, ease: "easeOut" }, y: { duration: 0.12, ease: "easeOut" } }}
        >
          {c.ch}
        </motion.span>
      ))}
      <div
        className="absolute"
        style={{
          left: cursorX + 2,
          top: cursorLine * lineGap + size * 0.02,
          width: 2,
          height: size * 0.95,
          background: OPENING_INK,
          boxShadow: "0 0 6px rgba(239,233,223,.35)",
          opacity: cursorGone ? 0 : blinkOn ? 0.9 : 0,
          transition: cursorGone ? `opacity ${CURSOR_FADE_MS}ms` : "none"
        }}
      />
    </div>
  );
}
