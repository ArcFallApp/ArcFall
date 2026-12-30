import { useEffect, useRef } from "react";
import { Moon, Power } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import type { PowerAction } from "../../lib/ipc/types";

interface Props {
  action: PowerAction;
  /** Seconds left on Rust's countdown; null = no countdown, nothing drawn; 0 = under way. */
  remaining: number | null;
  onNow: () => void;
  onCancel: () => void;
}

/** "When done" countdown: the queue finished, the computer sleeps or shuts down unless cancelled. */
export function WhenDoneModal({ action, remaining, onNow, onCancel }: Props) {
  const { t } = useI18n();
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const cancellable = remaining !== null && remaining > 0;
  // Escape = Cancel; taken in the capture phase: this window is above every other one.
  useEffect(() => {
    if (!cancellable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cancellable]);

  // Focus starts on the window itself: on a button, a Space or Enter typed for something else as
  // the window comes up would press it. Escape still cancels; Tab reaches both buttons.
  const boxRef = useRef<HTMLDivElement>(null);
  const shown = remaining !== null;
  useEffect(() => {
    if (shown) boxRef.current?.focus();
  }, [shown]);

  if (remaining === null) return null;
  const Icon = action === "sleep" ? Moon : Power;
  const acting = remaining === 0;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 no-drag">
      <div
        role="alertdialog"
        aria-labelledby="when-done-title"
        ref={boxRef}
        tabIndex={-1}
        className="outline-none bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-md p-6 space-y-4"
      >
        <div id="when-done-title" className="flex items-center gap-2 text-lg font-semibold text-white">
          <Icon size={18} className="text-[var(--accent)]" />
          <span>{t(`modal.whenDone.title.${action}`)}</span>
        </div>
        <div className="text-sm text-gray-300 tabular-nums">
          {acting
            ? t(`modal.whenDone.doing.${action}`)
            : t("modal.whenDone.remaining").replace("{seconds}", String(remaining))}
        </div>
        <div className="flex justify-end gap-3">
          <button
            disabled={acting}
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30 disabled:opacity-40 disabled:pointer-events-none"
          >
            {t("modal.whenDone.cancel")}
          </button>
          <button
            disabled={acting}
            onClick={onNow}
            className="px-4 py-2 rounded-lg bg-[var(--accent-fill)] text-white hover:brightness-110 disabled:opacity-40 disabled:pointer-events-none"
          >
            {t("modal.whenDone.now")}
          </button>
        </div>
      </div>
    </div>
  );
}
