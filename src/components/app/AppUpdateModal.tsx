import { useEffect } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { useAppUpdateStore } from "../../features/appUpdate/useAppUpdateStore";
import { formatMb, remainingSeconds, topHighlights } from "../../features/appUpdate/appUpdateModel";
import type { AppUpdateProgress } from "../../lib/ipc/types";
import { CARD_COLOURS, ICONS } from "./WhatsNewModal";

const releasePage = (version: string) => `https://github.com/ArcFallApp/ArcFall/releases/tag/v${version}`;

const ERROR_KEYS: Record<string, string> = {
  network: "appUpdate.error.network",
  badChecksum: "appUpdate.error.badChecksum"
};

const STEPS = ["appUpdate.step.downloading", "appUpdate.step.verifying", "appUpdate.step.restarting"] as const;

/** Which of the three steps is under way. Waiting for downloads comes after the check, before the restart. */
const currentStep = (progress: AppUpdateProgress | null): number => {
  switch (progress?.stage) {
    case "verifying":
      return 1;
    case "waiting":
    case "restarting":
      return 2;
    default:
      return 0;
  }
};

export function AppUpdateModal() {
  const phase = useAppUpdateStore(s => s.phase);
  const info = useAppUpdateStore(s => s.info);
  const notes = useAppUpdateStore(s => s.notes);
  const progress = useAppUpdateStore(s => s.progress);
  const samples = useAppUpdateStore(s => s.samples);
  const error = useAppUpdateStore(s => s.error);
  const later = useAppUpdateStore(s => s.later);
  const install = useAppUpdateStore(s => s.install);
  const cancel = useAppUpdateStore(s => s.cancel);
  const { t, rich, lang } = useI18n();
  const reduceMotion = useReducedMotion();

  const open = phase !== "idle" && info !== null;
  const installing = phase === "installing";

  useEffect(() => {
    if (!open || installing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") later();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, installing, later]);

  const formatDate = (date: string) =>
    new Intl.DateTimeFormat(lang === "turkish" ? "tr-TR" : "en-US", { day: "numeric", month: "long", year: "numeric" }).format(
      new Date(date + "T00:00:00")
    );

  return (
    <AnimatePresence>
      {open && info && (
        <motion.div
          key="app-update"
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduceMotion ? undefined : { opacity: 0 }}
          className="fixed inset-0 z-[9999] bg-black/60 flex items-center justify-center px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-update-title"
        >
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-[600px] max-h-[85vh] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] overflow-hidden"
            style={{
              backgroundImage:
                "radial-gradient(620px 360px at 0% 0%, rgb(var(--accent-rgb)/0.16), rgb(var(--accent-rgb)/0.06) 45%, transparent 100%)"
            }}
          >
            {installing ? (
              <Installing
                version={info.version}
                total={info.size}
                progress={progress}
                left={progress?.stage === "downloading" ? remainingSeconds(samples, progress.total) : null}
                onCancel={() => void cancel()}
              />
            ) : (
              <>
                <div className="relative px-6 pt-6 pb-4">
                  <button
                    type="button"
                    aria-label={t("appUpdate.close")}
                    onClick={later}
                    className="absolute top-3 right-3 p-2 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
                  >
                    <X size={18} />
                  </button>
                  {notes && (
                    <div className="text-[12px] uppercase tracking-wide text-[var(--accent-text)] font-semibold pr-10">
                      {rich("appUpdate.kicker", { values: { date: formatDate(notes.date) } })}
                    </div>
                  )}
                  <h2 id="app-update-title" className="mt-2 text-[24px] font-bold text-white leading-tight pr-10">
                    {rich("appUpdate.title", { values: { version: info.version } })}
                  </h2>
                  <p className="mt-2 text-[14px] text-gray-300 leading-relaxed">
                    {rich("appUpdate.current", { values: { current: info.current } })}
                  </p>
                </div>

                <div className="flex-1 overflow-y-auto px-6 pb-4">
                  {notes && (
                    <div className="space-y-3 pb-3">
                      {topHighlights(lang === "turkish" ? notes.tr : notes.en).map((h, i) => {
                        const Icon = ICONS[h.icon];
                        const colour = CARD_COLOURS[i % CARD_COLOURS.length];
                        return (
                          <div key={i} className="flex gap-3 rounded-lg bg-white/[0.03] border border-[var(--line)] p-3">
                            <div
                              className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center"
                              style={{ backgroundColor: `color-mix(in srgb, ${colour} 14%, transparent)`, color: colour }}
                            >
                              <Icon size={20} />
                            </div>
                            <div>
                              <div className="text-[14px] font-semibold text-white">{h.title}</div>
                              <div className="mt-0.5 text-[13px] text-gray-300 leading-relaxed">{h.text}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <a
                    href={releasePage(info.version)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[13px] font-semibold text-[var(--accent-text)] hover:underline"
                  >
                    {t("appUpdate.releaseNotes")}
                  </a>
                  {phase === "failed" && (
                    <p role="alert" className="mt-3 text-[13px] text-[var(--err)]">
                      {t((error && ERROR_KEYS[error]) || "appUpdate.error.other")}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-3 px-6 py-4 border-t border-[var(--line)]">
                  <span className="flex items-center gap-1.5 text-[13px] text-gray-400">
                    <ShieldCheck size={16} />
                    {formatMb(info.size, lang)}
                  </span>
                  <div className="ml-auto flex gap-3">
                    <button
                      type="button"
                      onClick={later}
                      className="min-h-[44px] px-4 rounded-md border border-[var(--line-strong)] text-gray-200 text-[14px] hover:bg-white/5 whitespace-nowrap"
                    >
                      {t("appUpdate.later")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="min-h-[44px] px-5 rounded-md bg-[var(--accent-fill)] text-white text-[14px] font-semibold hover:brightness-110 flex items-center gap-2 whitespace-nowrap"
                    >
                      <RefreshCw size={16} />
                      {t(phase === "failed" ? "appUpdate.retry" : "appUpdate.install")}
                    </button>
                  </div>
                </div>
              </>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Installing({
  version,
  total,
  progress,
  left,
  onCancel
}: {
  version: string;
  total: number;
  progress: AppUpdateProgress | null;
  left: number | null;
  onCancel: () => void;
}) {
  const { t, rich, lang } = useI18n();
  const size = progress?.stage === "downloading" ? progress.total || total : total;
  const received = progress?.stage === "downloading" ? progress.received : progress ? size : 0;
  const percent = size > 0 ? Math.min(100, (received / size) * 100) : 0;
  const step = currentStep(progress);
  const leftText =
    left === null
      ? null
      : left >= 60
        ? rich("appUpdate.leftMinutes", { values: { count: Math.ceil(left / 60) } })
        : rich("appUpdate.leftSeconds", { values: { count: Math.max(1, left) } });

  return (
    <>
      <div className="px-6 pt-6 pb-2">
        <h2 id="app-update-title" className="text-[24px] font-bold text-white leading-tight">
          {rich("appUpdate.downloadingTitle", { values: { version } })}
        </h2>
        <div className="mt-4 flex justify-between text-[13px] text-gray-300">
          <span>
            {formatMb(received, lang)} / {formatMb(size, lang)}
          </span>
          {leftText && <span className="text-gray-400">{leftText}</span>}
        </div>
        <div
          className="mt-2 h-2 rounded-full bg-white/10 overflow-hidden"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
        >
          <div className="h-full rounded-full bg-[var(--accent-fill)] transition-[width]" style={{ width: `${percent}%` }} />
        </div>
        <ol className="mt-5 space-y-2.5">
          {STEPS.map((key, i) => {
            const done = i < step;
            // While it waits for downloads, the restart has not begun yet.
            const current = i === step && progress?.stage !== "waiting";
            return (
              <li
                key={key}
                className={`flex items-center gap-2.5 text-[14px] ${current ? "text-white font-semibold" : done ? "text-gray-300" : "text-gray-500"}`}
              >
                <span
                  className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                    done
                      ? "bg-[var(--accent-fill)] border-transparent text-white"
                      : current
                        ? "border-[var(--accent-text)]"
                        : "border-[var(--line-strong)]"
                  }`}
                >
                  {done && <Check size={12} />}
                  {current && <span className="w-2 h-2 rounded-full bg-[var(--accent-text)]" />}
                </span>
                {t(key)}
              </li>
            );
          })}
        </ol>
        {progress?.stage === "waiting" && (
          <p className="mt-4 rounded-lg bg-white/[0.04] border border-[var(--line)] px-3 py-2 text-[13px] text-gray-300">
            {rich("appUpdate.waiting", { values: { count: progress.running } })}
          </p>
        )}
      </div>
      <div className="flex items-center gap-3 px-6 py-4 mt-4 border-t border-[var(--line)]">
        <span className="flex items-center gap-1.5 text-[13px] text-gray-400">
          <RefreshCw size={16} />
          {t("appUpdate.restartNote")}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="ml-auto min-h-[44px] px-4 rounded-md border border-[var(--line-strong)] text-gray-200 text-[14px] hover:bg-white/5 whitespace-nowrap"
        >
          {t("appUpdate.cancel")}
        </button>
      </div>
    </>
  );
}
