// The top-bar stopwatch: shows whether a timer is set and how long is left; opens the timer panel.
import { useEffect, useRef, useState } from "react";
import { Timer } from "lucide-react";
import { useI18n } from "../../../hooks/useI18n";
import { useSystemReducedMotion } from "../../../hooks/useSystemReducedMotion";
import type { Language } from "../../../i18n/translations";
import { useWhenDoneStore } from "../../../features/whenDone/useWhenDoneStore";
import { useStartScheduleStore } from "../../../features/startSchedule/useStartScheduleStore";
import { startSentence } from "../../../features/startSchedule/scheduleModel";
import { atTime, formatReadout, readout, type TimerWhen } from "../../../features/whenDone/timerModel";
import type { WhenDoneChoice } from "../../../features/whenDone/whenDoneModel";
import { TimerReadout } from "./TimerReadout";
import { TimerPanel } from "./TimerPanel";
import { useNow } from "./useNow";

type T = (key: string) => string;

/** The stopwatch's (and the footer mark's) tooltip. */
export function timerTip(
  s: { choice: WhenDoneChoice; when: TimerWhen; deadlineMs: number | null },
  lang: Language,
  t: T
): string {
  if (s.choice === "none") return t("timer.tip.off");
  if (s.when.kind === "queue" || s.deadlineMs === null) return t(`timer.tip.queue.${s.choice}`);
  return t(`timer.tip.timed.${s.choice}`).replace("{at}", atTime(s.deadlineMs, lang, t));
}

interface Props {
  queueRunning: boolean;
  reduceMotion: boolean;
}

export function TimerButton({ queueRunning, reduceMotion }: Props) {
  const { t, lang } = useI18n();
  const choice = useWhenDoneStore(s => s.choice);
  const when = useWhenDoneStore(s => s.when);
  const deadlineMs = useWhenDoneStore(s => s.deadlineMs);
  const remaining = useWhenDoneStore(s => s.remaining);
  const counting = useWhenDoneStore(s => s.counting);
  const schedule = useStartScheduleStore(s => s.schedule);
  const gate = useStartScheduleStore(s => s.gate);
  const systemStill = useSystemReducedMotion();
  const scheduled = schedule.mode !== "now";
  const now = useNow((choice !== "none" && deadlineMs !== null) || scheduled);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  // The countdown window takes over (and dims the app): the panel would sit open above it.
  useEffect(() => {
    if (counting) setOpen(false);
  }, [counting]);

  const set = choice !== "none";
  const shown = set ? readout({ deadlineMs, remaining: counting ? remaining : null }, now) : null;
  const warn = set && counting && remaining !== null;
  // The start schedule's sentence joins the tip, without its full stop.
  const start = startSentence(schedule, gate, now, lang as Language, t)?.replace(/\.$/, "") ?? null;
  const tip = [set || !start ? timerTip({ choice, when, deadlineMs }, lang as Language, t) : null, start]
    .filter(Boolean)
    .join(" · ");
  const colour = warn ? "text-[var(--timer-warn)]" : set || scheduled ? "text-[var(--accent)]" : "text-[var(--text-icon)] hover:text-white";
  return (
    <span className="relative flex">
      <button
        ref={anchorRef}
        type="button"
        title={tip}
        aria-label={tip}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className={`h-8 min-w-8 px-[7px] rounded-md flex items-center gap-1.5 hover:bg-white/5 transition-colors ${colour}`}
      >
        <Timer size={17} className="shrink-0" />
        <TimerReadout text={shown ? formatReadout(shown, t) : null} still={reduceMotion || systemStill} />
      </button>
      {open && <TimerPanel queueRunning={queueRunning} onClose={() => setOpen(false)} anchorRef={anchorRef} />}
    </span>
  );
}
