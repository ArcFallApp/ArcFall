// The timer panel's left column: when downloads may start — now, once at a time, or every day in
// a window.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../../../hooks/useI18n";
import { ipc } from "../../../lib/ipc";
import type { StartMode } from "../../../lib/ipc/types";
import type { Language } from "../../../i18n/translations";
import { useStartScheduleStore } from "../../../features/startSchedule/useStartScheduleStore";
import { dayName, hm, parseHm, stripSegments } from "../../../features/startSchedule/scheduleModel";
import { trTimeSuffix } from "../../../features/whenDone/timerModel";
import { selectApp, useSettingsStore } from "../../../features/settings/useSettingsStore";
import { TrayHint } from "../TrayHint";
import { useNow } from "./useNow";

const MODES: StartMode[] = ["now", "once", "daily"];
const DAY_MS = 24 * 60;

export function StartColumn() {
  const { t, lang } = useI18n();
  const schedule = useStartScheduleStore(s => s.schedule);
  const storeError = useStartScheduleStore(s => s.error);
  const [rangeError, setRangeError] = useState(false);
  const [hint, setHint] = useState(false);
  const hintAsked = useRef(false);
  const now = useNow(schedule.mode === "daily");

  const update = (patch: Parameters<ReturnType<typeof useStartScheduleStore.getState>["update"]>[0]) => {
    setRangeError(false);
    return useStartScheduleStore.getState().update(patch);
  };

  const markHintShown = () => {
    useStartScheduleStore.setState(s => ({ schedule: { ...s.schedule, trayHintShown: true } }));
    void ipc.startScheduleTrayHintShown().catch(() => {});
  };
  // The panel can close with the question open: that counts as asked too.
  const hintOpen = useRef(false);
  hintOpen.current = hint;
  useEffect(() => () => {
    if (hintOpen.current) markHintShown();
  }, []);

  const setMode = async (mode: StartMode) => {
    const ok = await update({ mode });
    if (!ok || mode === "now" || hintAsked.current) return;
    const app = selectApp(useSettingsStore.getState());
    if (useStartScheduleStore.getState().schedule.trayHintShown || !app || app.closeToTray) return;
    hintAsked.current = true;
    setHint(true);
  };

  const toggleDay = (i: number) => {
    const bit = 1 << i;
    const days = schedule.days ^ bit;
    if (days === 0) return;
    void update({ days });
  };

  const endText =
    lang === "turkish"
      ? `${hm(schedule.endMin)}'${trTimeSuffix(Math.floor(schedule.endMin / 60), schedule.endMin % 60)}`
      : hm(schedule.endMin);
  const nowDate = new Date(now);
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  const error = rangeError ? "schedule.error.range" : storeError;

  return (
    <div className="space-y-3">
      <div className="px-1 text-[11px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">{t("schedule.title")}</div>
      <div role="radiogroup" aria-label={t("schedule.title")} className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[var(--bg-deep)]">
        {MODES.map(m => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={schedule.mode === m}
            onClick={() => void setMode(m)}
            className={`py-1 rounded text-[13px] transition-colors ${
              schedule.mode === m ? "bg-[var(--accent-fill)] text-white" : "text-gray-300 hover:text-white"
            }`}
          >
            {t(`schedule.mode.${m}`)}
          </button>
        ))}
      </div>

      {schedule.mode === "once" && (
        <TimeCard label={t("schedule.start")} value={schedule.onceMin} onSet={m => void update({ onceMin: m })} onInvalid={() => setRangeError(true)} />
      )}

      {schedule.mode === "daily" && (
        <>
          <div className="flex items-center gap-2">
            <TimeCard label={t("schedule.start")} value={schedule.startMin} onSet={m => void update({ startMin: m })} onInvalid={() => setRangeError(true)} />
            <span aria-hidden className="text-[var(--text-muted)]">→</span>
            <TimeCard label={t("schedule.end")} value={schedule.endMin} onSet={m => void update({ endMin: m })} onInvalid={() => setRangeError(true)} />
          </div>

          <div aria-hidden>
            <div className="relative h-1.5 rounded-full bg-[var(--bg-deep)]">
              {stripSegments(schedule.startMin, schedule.endMin).map(([a, b]) => (
                <div
                  key={a}
                  className="absolute inset-y-0 rounded-full bg-[var(--accent)]"
                  style={{ left: `${(a / DAY_MS) * 100}%`, width: `${((b - a) / DAY_MS) * 100}%` }}
                />
              ))}
              <div className="absolute -top-1 -bottom-1 w-px bg-white" style={{ left: `${(nowMin / DAY_MS) * 100}%` }} />
            </div>
            <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[var(--text-muted)]">
              {["00", "06", "12", "18", "24"].map(h => (
                <span key={h}>{h}</span>
              ))}
            </div>
          </div>

          <div className="flex justify-between">
            {Array.from({ length: 7 }, (_, i) => {
              const on = (schedule.days & (1 << i)) !== 0;
              const last = on && (schedule.days & ~(1 << i)) === 0;
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={on}
                  disabled={last}
                  onClick={() => toggleDay(i)}
                  className={`w-8 h-8 rounded-full text-[11px] border transition-colors disabled:cursor-default ${
                    on
                      ? "border-[var(--accent)] bg-[rgb(var(--accent-rgb)/0.12)] text-[var(--accent)]"
                      : "border-[var(--line-soft)] text-[var(--text-muted)] hover:text-white"
                  }`}
                >
                  {dayName(i, t)}
                </button>
              );
            })}
          </div>

          <label className="flex items-center gap-2 text-[13px] text-gray-200 cursor-pointer">
            <input
              type="checkbox"
              checked={schedule.pauseAtEnd}
              onChange={e => void update({ pauseAtEnd: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            {t("schedule.pauseAtEnd").replace("{end}", endText)}
          </label>
        </>
      )}

      {error && schedule.mode !== "now" && <div className="px-1 text-[12px] text-warn">{t(error)}</div>}
      {hint && (
        <TrayHint
          message={t("schedule.trayHint")}
          onShown={() => {
            setHint(false);
            markHintShown();
          }}
        />
      )}
    </div>
  );
}

/** "BAŞLA 01:00": click to type the time; ↑/↓ a minute, with Shift a quarter. */
function TimeCard({
  label,
  value,
  onSet,
  onInvalid
}: {
  label: string;
  value: number;
  onSet: (minutes: number) => void;
  onInvalid: () => void;
}) {
  const [draft, setDraftState] = useState<string | null>(null);
  // Read by commit: a blur right after Escape must not save the time just given up.
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const wrap = (m: number) => ((m % DAY_MS) + DAY_MS) % DAY_MS;
  const stepOf = (e: KeyboardEvent) => (e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0) * (e.shiftKey ? 15 : 1);

  const commit = () => {
    const typed = draftRef.current;
    if (typed === null) return;
    const m = parseHm(typed);
    setDraft(null);
    if (m === null) {
      onInvalid();
      return;
    }
    if (m !== value) onSet(m);
  };

  const box = "flex-1 min-w-0 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-deep)] px-3 py-2 text-left";
  if (draft !== null) {
    return (
      <div className={box}>
        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">{label}</div>
        <input
          autoFocus
          type="text"
          inputMode="numeric"
          aria-label={label}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") commit();
            else if (e.key === "Escape") {
              // Gives the typed time up; the panel stays open.
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              setDraft(null);
            } else {
              const step = stepOf(e);
              if (step === 0) return;
              e.preventDefault();
              setDraft(hm(wrap((parseHm(draft) ?? value) + step)));
            }
          }}
          onBlur={commit}
          className="w-full bg-transparent text-[26px] font-light tabular-nums text-white focus:outline-none"
        />
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label={`${label} ${hm(value)}`}
      onClick={() => setDraft(hm(value))}
      onKeyDown={e => {
        const step = stepOf(e);
        if (step === 0) return;
        e.preventDefault();
        onSet(wrap(value + step));
      }}
      className={`${box} hover:border-[var(--accent)] focus:outline-none focus:border-[var(--accent)]`}
    >
      <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">{label}</div>
      <div className="text-[26px] font-light tabular-nums text-white leading-tight">{hm(value)}</div>
    </button>
  );
}
