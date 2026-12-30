// The timer panel under the top-bar stopwatch: Off | Sleep | Shut down, then when. Every click acts
// at once; there is no Start button.
import { useEffect, useRef, useState, type RefObject } from "react";
import { Check } from "lucide-react";
import { useI18n } from "../../../hooks/useI18n";
import { useWhenDoneStore } from "../../../features/whenDone/useWhenDoneStore";
import { clockTime, formatDuration, parseMinutes, PRESET_MINUTES, type TimerWhen } from "../../../features/whenDone/timerModel";
import type { WhenDoneChoice } from "../../../features/whenDone/whenDoneModel";
import { useNow } from "./useNow";
import { StartColumn } from "./StartColumn";
import { useStartScheduleStore } from "../../../features/startSchedule/useStartScheduleStore";
import { startSentence } from "../../../features/startSchedule/scheduleModel";
import type { Language } from "../../../i18n/translations";

const ACTIONS: WhenDoneChoice[] = ["none", "sleep", "shutdown"];
const PRESET_KEYS: Record<(typeof PRESET_MINUTES)[number], string> = {
  15: "timer.when.m15",
  30: "timer.when.m30",
  60: "timer.when.h1",
  120: "timer.when.h2"
};
const isPreset = (m: number) => (PRESET_MINUTES as readonly number[]).includes(m);

interface Props {
  queueRunning: boolean;
  onClose: () => void;
  /** The stopwatch: a click on it toggles the panel itself, so it does not count as outside. */
  anchorRef: RefObject<HTMLElement>;
}

export function TimerPanel({ queueRunning, onClose, anchorRef }: Props) {
  const { t, lang } = useI18n();
  const choice = useWhenDoneStore(s => s.choice);
  const when = useWhenDoneStore(s => s.when);
  const deadlineMs = useWhenDoneStore(s => s.deadlineMs);
  const schedule = useStartScheduleStore(s => s.schedule);
  const gate = useStartScheduleStore(s => s.gate);
  const now = useNow((choice !== "none" && when.kind === "minutes") || schedule.mode !== "now");
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Set from below each render: a click outside closes the panel before the box would blur.
  const commitRef = useRef<(fromEnter: boolean) => void>(() => {});

  const customWhen = when.kind === "minutes" && !isPreset(when.minutes) ? when.minutes : null;
  const [draft, setDraft] = useState(customWhen === null ? "" : String(customWhen));
  const [invalid, setInvalid] = useState(false);
  // The box follows the length: a preset or "when downloads finish" empties it, or leaving the box
  // later would set the old typed length again.
  useEffect(() => {
    setDraft(customWhen === null ? "" : String(customWhen));
  }, [customWhen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (rootRef.current?.contains(target) || anchorRef.current?.contains(target))) return;
      // The start column's tray question sits on the body, above the panel.
      if (target instanceof Element && target.closest("[data-keep-timer-panel]")) return;
      // The panel goes before focus moves, so the box's blur never comes: leaving it this way
      // sets the typed length too (Escape still discards it).
      commitRef.current(false);
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [anchorRef]);

  const off = choice === "none";
  const pick = (next: TimerWhen) => {
    if (off) return;
    setInvalid(false);
    useWhenDoneStore.getState().setWhen(next, queueRunning);
  };
  const commitCustom = (fromEnter: boolean) => {
    if (off) return;
    if (draft.trim() === "" && !fromEnter) return;
    const minutes = parseMinutes(draft);
    if (minutes === null) {
      setInvalid(true);
      return;
    }
    // Leaving the box unchanged must not restart a running timer.
    if (!fromEnter && customWhen === minutes) return;
    pick({ kind: "minutes", minutes });
  };
  commitRef.current = commitCustom;

  const sentence = (() => {
    if (off) return t("timer.status.off");
    if (when.kind === "queue") return t(`timer.status.queue.${choice}`);
    const end = deadlineMs ?? now + when.minutes * 60_000;
    const left = Math.max(1, Math.ceil((end - now) / 60_000));
    return t(`timer.status.timed.${choice}`)
      .replace("{duration}", formatDuration(left, t))
      .replace("{time}", clockTime(end, t));
  })();

  // One sentence under both columns: when downloads start, then what happens when they finish.
  const startPart = startSentence(schedule, gate, now, lang as Language, t);
  const footer = [startPart, off && startPart ? null : sentence, startPart ? t("schedule.awake") : null]
    .filter(Boolean)
    .join(" ");

  const rowClass = (checked: boolean) =>
    `w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-sm text-left ${
      checked ? "bg-[rgb(var(--accent-rgb)/0.12)] text-[var(--accent)]" : "text-gray-200 hover:bg-[var(--bg-raised)]"
    }`;
  const mark = (checked: boolean) => (
    <span className="w-4 flex justify-center">{checked && <Check size={14} />}</span>
  );

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-labelledby="timer-panel-title"
      className="absolute right-0 top-full mt-2 w-[560px] max-w-[calc(100vw-16px)] bg-[var(--bg-field)] border border-[var(--line-soft)] rounded-md shadow-lg p-3 space-y-3 z-[200] text-left cursor-default"
      onClick={e => e.stopPropagation()}
    >
      <div id="timer-panel-title" className="text-sm font-semibold text-white">
        {t("timer.title")}
      </div>

      <div className="grid grid-cols-2 gap-4">
      <StartColumn />

      <div className="space-y-3 border-l border-[var(--line-soft)] pl-4">
      <div className="px-1 text-[11px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">{t("timer.section.end")}</div>
      <div role="radiogroup" aria-label={t("timer.title")} className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[var(--bg-deep)]">
        {ACTIONS.map(a => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={choice === a}
            onClick={() => useWhenDoneStore.getState().setAction(a, queueRunning)}
            className={`py-1 rounded text-[13px] transition-colors ${
              choice === a ? "bg-[var(--accent-fill)] text-white" : "text-gray-300 hover:text-white"
            }`}
          >
            {t(`timer.action.${a}`)}
          </button>
        ))}
      </div>

      <div
        role="group"
        aria-label={t("timer.when")}
        aria-disabled={off}
        className={`space-y-0.5 ${off ? "opacity-40 pointer-events-none" : ""}`}
      >
        <div className="px-1 pb-1 text-[11px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">{t("timer.when")}</div>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={when.kind === "queue"}
          aria-label={t("timer.when.queue")}
          className={rowClass(when.kind === "queue")}
          onClick={() => pick({ kind: "queue" })}
        >
          {mark(when.kind === "queue")}
          {t("timer.when.queue")}
        </button>
        <div className="border-t border-[var(--line-strong)] my-1" />
        {PRESET_MINUTES.map(m => {
          const checked = when.kind === "minutes" && when.minutes === m;
          return (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              aria-label={t(PRESET_KEYS[m])}
              className={rowClass(checked)}
              onClick={() => pick({ kind: "minutes", minutes: m })}
            >
              {mark(checked)}
              {t(PRESET_KEYS[m])}
            </button>
          );
        })}
        <div
          role="menuitemradio"
          aria-checked={customWhen !== null}
          aria-label={t("timer.custom.after")}
          className={rowClass(customWhen !== null)}
        >
          {mark(customWhen !== null)}
          {t("timer.custom.before") && <span>{t("timer.custom.before")}</span>}
          <input
            type="text"
            inputMode="numeric"
            disabled={off}
            value={draft}
            onChange={e => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            onKeyDown={e => {
              if (e.key === "Enter") commitCustom(true);
            }}
            onBlur={() => commitCustom(false)}
            className="w-14 px-1.5 py-0.5 rounded bg-[var(--bg-deep)] border border-[var(--line-soft)] text-white text-center tabular-nums focus:outline-none focus:border-[var(--accent)]"
          />
          <span>{t("timer.custom.after")}</span>
        </div>
        {invalid && <div className="px-2.5 text-[12px] text-warn">{t("timer.custom.invalid")}</div>}
      </div>
      </div>
      </div>

      <p data-timer-sentence className="text-[12px] leading-snug text-gray-400">{footer}</p>
    </div>
  );
}
