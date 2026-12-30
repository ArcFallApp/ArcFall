import { AnimatePresence, motion } from "framer-motion";

// The widest forms in either language: the box keeps their width, so "10 dk" -> "9 dk" does not
// move the folder icon beside it.
const SIZER = ["23:59", "59 dk", "59 sn", "59 min", "59 s"];
const ROLL = { duration: 0.38, ease: [0.22, 1, 0.36, 1] };

interface Props {
  /** Null: nothing beside the stopwatch. */
  text: string | null;
  /** Reduced motion: the text just changes. */
  still: boolean;
}

/** The time left beside the stopwatch; a changed character rolls up and out, the new one in from
 *  below. Characters are keyed from the right, so 45 -> 44 moves only the last digit. */
export function TimerReadout({ text, still }: Props) {
  if (text === null) return null;
  const chars = Array.from(text);
  return (
    <span className="inline-grid text-[12px] leading-none tabular-nums translate-y-[1.5px]">
      <span data-timer-sizer aria-hidden="true" className="invisible col-start-1 row-start-1 grid">
        {SIZER.map(s => (
          <span key={s} className="col-start-1 row-start-1 whitespace-pre">
            {s}
          </span>
        ))}
      </span>
      <span data-timer-text={text} className="col-start-1 row-start-1 flex overflow-hidden whitespace-pre">
        {still
          ? text
          : chars.map((c, i) => (
              <span key={chars.length - i} className="relative inline-flex">
                <AnimatePresence initial={false} mode="popLayout">
                  <motion.span
                    data-roll
                    key={c}
                    initial={{ y: "100%", opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: "-100%", opacity: 0 }}
                    transition={ROLL}
                  >
                    {c}
                  </motion.span>
                </AnimatePresence>
              </span>
            ))}
      </span>
    </span>
  );
}
