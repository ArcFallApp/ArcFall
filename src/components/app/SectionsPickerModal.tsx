// "Choose parts": the window that picks chapters and time ranges of a link before it downloads
// (each part its own file). Shown before the format window when both are on.
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, Plus, Scissors, Trash2, X } from "lucide-react";
import { downloadErrorText } from "../../lib/downloadErrorMessage";
import { useI18n } from "../../hooks/useI18n";
import { useFocusTrap } from "../../hooks/useSettingsLayer";
import type { AskRequest } from "../../features/askFormat/useAskFormat";
import { useFormatsAnswer } from "../../features/askFormat/useFormatsAnswer";
import { checkRange, formatTime, type RangeRow } from "../../features/sections/timeText";
import { buildSections } from "../../features/sections/sectionsChoice";
import type { Profile, SectionsChoice, VideoAnswer } from "../../lib/ipc/types";

type Props = {
  request: AskRequest;
  profile: Profile;
  /** `sections` null: the whole video. `answer`: the info fetched here (the format window reuses it). */
  onDone: (req: AskRequest, sections: SectionsChoice | null, answer: VideoAnswer) => void;
  /** `playlist`: the link is a list (no parts are chosen for lists). */
  onWithProfile: (req: AskRequest, playlist: boolean) => void;
  onCancel: () => void;
  /** A prompt above the window (dependencies, clipboard) is open: it keeps Escape and Tab. */
  layerAbove: boolean;
};

const secondaryButton =
  "min-h-[36px] px-4 rounded-md border border-[var(--line-strong)] bg-transparent text-[13px] text-gray-200 hover:bg-white/5";
const primaryButton =
  "min-h-[36px] px-5 rounded-md bg-[var(--accent-fill)] text-white text-[13px] font-semibold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed";

export function SectionsPickerModal({ request, profile, onDone, onWithProfile, onCancel, layerAbove }: Props) {
  const { t } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const layerAboveRef = useRef(layerAbove);
  layerAboveRef.current = layerAbove;
  useFocusTrap(panel, true, () => layerAboveRef.current);

  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const withProfileRef = useRef(onWithProfile);
  withProfileRef.current = onWithProfile;
  const { phase, retry } = useFormatsAnswer(request, profile.id, () => withProfileRef.current(request, true));

  // Escape cancels (capture phase, as in the format window); a prompt above keeps the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || layerAboveRef.current) return;
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const { cookiesFromBrowser, cookiesBrowser } = profile.settings;
  const errorText = (raw: string) =>
    downloadErrorText(raw, { cookiesBrowser: cookiesFromBrowser && cookiesBrowser !== "none" ? cookiesBrowser : undefined }, t) ?? raw;

  const cancelButton = (
    <button type="button" onClick={onCancel} className={secondaryButton}>
      {t("askFormat.cancel")}
    </button>
  );

  const answer = phase.kind === "list" ? phase.answer : null;

  return (
    <div
      className="fixed inset-0 z-[9999] bg-black/60 flex items-center justify-center px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sections-picker-title"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="w-full max-w-[640px] max-h-[85vh] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] overflow-hidden outline-none"
      >
        <div className="relative flex items-start gap-3 px-5 pt-5 pb-3">
          <Scissors size={20} className="mt-0.5 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0 flex-1 pr-8">
            <h2 id="sections-picker-title" className="text-[17px] font-bold text-white">
              {t("parts.title")}
            </h2>
            {answer ? (
              <div className="mt-0.5 text-[13px] text-gray-300 break-words">
                {answer.title ?? request.url}
                {answer.uploader && <span className="text-gray-500"> · {answer.uploader}</span>}
                {answer.durationSec !== null && <span className="text-gray-500"> · {formatTime(answer.durationSec)}</span>}
              </div>
            ) : (
              <div className="mt-0.5 text-[12px] text-gray-500 break-all">{request.url}</div>
            )}
          </div>
          <button
            type="button"
            aria-label={t("askFormat.close")}
            title={t("askFormat.close")}
            onClick={onCancel}
            className="absolute top-3 right-3 p-2 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
          >
            <X size={18} />
          </button>
        </div>

        {phase.kind === "loading" && (
          <>
            <div className="flex items-center gap-3 px-5 py-10 justify-center text-[14px] text-gray-300">
              <Loader2 size={18} className="animate-spin text-[var(--accent)]" />
              {t("parts.loading")}
            </div>
            <div className="flex justify-end gap-3 px-5 py-4 border-t border-[var(--line)]">{cancelButton}</div>
          </>
        )}

        {phase.kind === "error" && (
          <>
            <div className="flex items-start gap-3 px-5 py-6 text-[14px] text-[var(--err-muted)]" title={phase.raw}>
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <span className="break-words">{errorText(phase.raw)}</span>
            </div>
            <div className="flex justify-end gap-3 px-5 py-4 border-t border-[var(--line)]">
              {cancelButton}
              <button type="button" onClick={() => onWithProfile(request, false)} className={secondaryButton}>
                {t("askFormat.withProfile")}
              </button>
              <button type="button" onClick={retry} className={primaryButton}>
                {t("askFormat.retry")}
              </button>
            </div>
          </>
        )}

        {answer && (
          <PartsForm
            answer={answer}
            audioOnly={profile.settings.audioOnly}
            next={request.steps.format}
            cancelButton={cancelButton}
            onSubmit={sections => onDone(request, sections, answer)}
          />
        )}
      </div>
    </div>
  );
}

function PartsForm({
  answer,
  audioOnly,
  next,
  cancelButton,
  onSubmit
}: {
  answer: VideoAnswer;
  audioOnly: boolean;
  next: boolean;
  cancelButton: React.ReactNode;
  onSubmit: (sections: SectionsChoice | null) => void;
}) {
  const { t } = useI18n();
  const { chapters, durationSec } = answer;
  const [picked, setPicked] = useState<number[]>([]);
  const [rows, setRows] = useState<RangeRow[]>([{ start: "", end: "" }]);
  const [exact, setExact] = useState(false);

  const checks = useMemo(() => rows.map(r => checkRange(r, durationSec)), [rows, durationSec]);
  const anyBad = checks.some(c => c.kind === "bad");
  // Audio has no keyframes to cut at: exact cut only matters with video.
  const sections = useMemo(
    () => buildSections(chapters, [...picked].sort((a, b) => a - b), rows, durationSec, !audioOnly && exact),
    [chapters, picked, rows, durationSec, audioOnly, exact]
  );
  const count = sections?.items.length ?? 0;

  const togglePick = (i: number) => setPicked(p => (p.includes(i) ? p.filter(x => x !== i) : [...p, i]));
  const setRow = (i: number, patch: Partial<RangeRow>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const reason = (r: "start" | "end" | "order" | "beyond") =>
    r === "beyond" ? t("parts.err.beyond").replace("{length}", () => formatTime(durationSec ?? 0)) : t(`parts.err.${r}`);

  const inputClass =
    "w-[96px] h-8 px-2 rounded-md bg-[var(--bg-strong)] border text-[13px] text-white placeholder:text-gray-500 outline-none focus:border-[var(--accent)]";

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-3">
        <h3 className="mt-1 mb-2 text-[12px] font-semibold uppercase tracking-wide text-gray-400">{t("parts.chapters")}</h3>
        {chapters.length === 0 ? (
          <div className="text-[13px] text-gray-400">{t("parts.noChapters")}</div>
        ) : (
          <div className="max-h-[180px] overflow-y-auto rounded-md border border-[var(--line)]">
            {chapters.map((ch, i) => (
              <label
                key={i}
                className="flex items-center gap-3 px-3 py-1.5 text-[13px] text-gray-200 hover:bg-white/5 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={picked.includes(i)}
                  onChange={() => togglePick(i)}
                  className="accent-[var(--accent)]"
                />
                <span className="w-6 text-right tabular-nums text-gray-500">{String(i + 1).padStart(2, "0")}</span>
                <span className="flex-1 min-w-0 truncate">{ch.title}</span>
                <span className="tabular-nums text-gray-400">{`${formatTime(ch.startSec)}–${formatTime(ch.endSec)}`}</span>
              </label>
            ))}
          </div>
        )}

        <h3 className="mt-4 mb-2 text-[12px] font-semibold uppercase tracking-wide text-gray-400">{t("parts.ranges")}</h3>
        <div className="flex flex-col gap-2">
          {rows.map((row, i) => {
            const c = checks[i];
            const bad = c.kind === "bad" ? c.reason : null;
            const startBad = bad === "start" || bad === "beyond";
            const endBad = bad === "end" || bad === "order" || bad === "beyond";
            return (
              <div key={i}>
                <div className="flex items-center gap-2">
                  <input
                    aria-label={t("parts.start")}
                    placeholder="0:00"
                    value={row.start}
                    onChange={e => setRow(i, { start: e.target.value })}
                    className={`${inputClass} ${startBad ? "border-[var(--err-muted)]" : "border-[var(--line)]"}`}
                  />
                  <span className="text-gray-500">–</span>
                  <input
                    aria-label={t("parts.end")}
                    placeholder={t("parts.toEnd")}
                    value={row.end}
                    onChange={e => setRow(i, { end: e.target.value })}
                    className={`${inputClass} ${endBad ? "border-[var(--err-muted)]" : "border-[var(--line)]"}`}
                  />
                  <button
                    type="button"
                    aria-label={t("parts.removeRange")}
                    title={t("parts.removeRange")}
                    onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}
                    className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                {bad && <div className="mt-1 text-[12px] text-[var(--err-muted)]">{reason(bad)}</div>}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => setRows(rs => [...rs, { start: "", end: "" }])}
          className="mt-2 inline-flex items-center gap-1 text-[13px] text-[var(--accent)] hover:underline"
          aria-label={t("parts.addRange")}
        >
          <Plus size={14} />
          {t("parts.addRange").replace(/^\+\s*/, "")}
        </button>

        {!audioOnly && (
          <label className="mt-4 flex items-center gap-2 cursor-pointer text-[13px] text-gray-200" title={t("parts.exactHint")}>
            <button
              type="button"
              role="switch"
              aria-label={t("parts.exact")}
              aria-checked={exact}
              onClick={() => setExact(v => !v)}
              className={`relative w-8 h-[18px] rounded-full transition-colors ${exact ? "bg-[var(--accent)]" : "bg-[var(--bg-strong)]"}`}
            >
              <span
                className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-all ${exact ? "left-[16px]" : "left-[2px]"}`}
              />
            </button>
            <span>{t("parts.exact")}</span>
            <span className="text-gray-500">— {t("parts.exactHint")}</span>
          </label>
        )}
      </div>

      <div className="flex items-center gap-3 px-5 py-4 border-t border-[var(--line)]">
        <span className="mr-auto text-[13px] text-gray-400 tabular-nums">
          {count > 0 && t(count === 1 ? "parts.count.one" : "parts.count").replace("{n}", () => String(count))}
        </span>
        {cancelButton}
        <button type="button" onClick={() => onSubmit(null)} className={secondaryButton}>
          {t("parts.whole")}
        </button>
        <button type="button" disabled={!sections || anyBad} onClick={() => onSubmit(sections)} className={primaryButton}>
          {t(next ? "parts.next" : "parts.download")}
        </button>
      </div>
    </>
  );
}
