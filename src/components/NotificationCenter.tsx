import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, X, CheckCheck } from "lucide-react";
import { useI18n } from "../hooks/useI18n";

interface Toast {
  id: string;
  message: string;
  type: "success" | "error" | "warning";
  count?: number;
  durationMs?: number;
  placement?: "top" | "bottom";
}

interface Props {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}

export function NotificationCenter({ toasts, onDismiss }: Props) {
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    const activeIds = new Set(toasts.map(toast => toast.id));

    // Drop leftover timers for toasts that are no longer present (already dismissed elsewhere).
    timers.forEach((timerId, id) => {
      if (!activeIds.has(id)) {
        clearTimeout(timerId);
        timers.delete(id);
      }
    });

    // Only schedule dismissal for toasts that don't already have a timer running,
    // so unrelated re-renders don't reset the countdown for toasts already ticking down.
    toasts.forEach(toast => {
      if (timers.has(toast.id)) return;

      const ttl =
        typeof toast.durationMs === "number" && toast.durationMs > 0
          ? toast.durationMs
          : toast.type === "error"
            ? 2000
            : toast.type === "warning"
              ? 2500
              : 3000;

      const timerId = setTimeout(() => {
        timers.delete(toast.id);
        onDismiss(toast.id);
      }, ttl);
      timers.set(toast.id, timerId);
    });
  }, [toasts, onDismiss]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(timerId => clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const { t } = useI18n();
  const topToasts = toasts.filter(toast => toast.placement === "top");
  const bottomToasts = toasts.filter(toast => toast.placement !== "top");

  const renderToast = (toast: Toast, fromTop: boolean) => (
    <motion.div
      key={toast.id}
      initial={fromTop ? { opacity: 0, y: -24, scale: 0.98 } : { opacity: 0, y: 20, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={fromTop ? { opacity: 0, y: -16, scale: 0.98 } : { opacity: 0, y: 10, scale: 0.95 }}
      className={`${fromTop
        ? "bg-[var(--err-bg)] border border-[var(--err-line)]"
        : "glass border border-white/10"
        } rounded-xl p-3 text-[12px] leading-5 flex items-start gap-3 w-full break-words`}
    >
      <div
        className={`h-8 w-8 rounded-lg flex items-center justify-center ${toast.type === "success"
          ? "bg-success/20 text-success"
          : toast.type === "warning"
            ? "bg-warn/20 text-warn"
            : "bg-danger/20 text-danger"
          }`}
      >
        {toast.type === "success" ? <CheckCheck size={16} /> : <AlertTriangle size={16} />}
      </div>

      <div className="flex-1 text-gray-100 flex items-center gap-2">
        <span>{toast.message}</span>

        {toast.count && toast.count > 1 && (
          <span className="px-2 py-[2px] rounded-full bg-[var(--bg-raised)] text-[11px] text-gray-100">
            ×{toast.count}
          </span>
        )}
      </div>

      <button
        className="text-gray-400 hover:text-white"
        onClick={() => onDismiss(toast.id)}
        aria-label={t("notificationCenter.dismiss")}
      >
        <X size={16} />
      </button>
    </motion.div>
  );

  return (
    <>
      {/* Both stacks sit above every window (z-9999): a refused setting must be seen while
          Settings is open, and settings errors land in the bottom stack. */}
      <div className="fixed top-16 md:top-20 left-1/2 -translate-x-1/2 z-[10000] space-y-3 w-[min(92vw,520px)]">
        <AnimatePresence>
          {topToasts.map(toast => renderToast(toast, true))}
        </AnimatePresence>
      </div>

      <div className="fixed bottom-6 left-6 z-[10000] space-y-3 max-w-md">
        <AnimatePresence>
          {bottomToasts.map(toast => renderToast(toast, false))}
        </AnimatePresence>
      </div>
    </>
  );
}

