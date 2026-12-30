import { Minus, Square, X } from "lucide-react";
import { ipc } from "../lib/ipc";
import { useI18n } from "../hooks/useI18n";

export function WindowControls() {
  const {t} = useI18n();
  const handle = (action: "minimize" | "maximize" | "close") => {
    ipc.windowAction(action);
  };

  return (
    <div className="flex items-center gap-1 text-gray-200 select-none">
      <button
        onClick={() => handle("minimize")}
        className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-[var(--bg-card)] transition"
        aria-label={t("window.settings.minimize")}
      >
        <Minus size={14} />
      </button>
      <button
        onClick={() => handle("maximize")}
        className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-[var(--bg-card)] transition"
        aria-label={t("window.settings.maximize")}
      >
        <Square size={12} />
      </button>
      <button
        onClick={() => handle("close")}
        className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-[var(--err-bg)] hover:text-danger transition"
        aria-label={t("window.settings.closeWindow")}
      >
        <X size={14} />
      </button>
    </div>
  );
}
