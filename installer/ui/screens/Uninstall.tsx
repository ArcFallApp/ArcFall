// Screen 6: what to remove besides the app (both off), then "removed" or an error.
import { useEffect, useRef, useState } from "react";
import { api, type FinishedEvent } from "../api";
import { Check, GhostButton, PrimaryButton } from "../components/Controls";
import { t, type Lang } from "../i18n";

type Phase = "ask" | "working" | "done" | "failed";

export function Uninstall({
  lang,
  onBusy,
  onCancel,
}: {
  lang: Lang;
  onBusy?: (busy: boolean) => void;
  /** Opened from the setup's Welcome: "Cancel" goes back there instead of closing the window. */
  onCancel?: () => void;
}) {
  const [settings, setSettings] = useState(false);
  const [components, setComponents] = useState(false);
  const [phase, setPhase] = useState<Phase>("ask");
  const [error, setError] = useState<string | null>(null);
  const offRef = useRef<(() => void) | null>(null);

  useEffect(() => () => offRef.current?.(), []);

  const finish = (e: FinishedEvent) => {
    onBusy?.(false);
    setPhase(e.ok ? "done" : "failed");
    setError(e.error ?? null);
  };

  const start = async () => {
    setPhase("working");
    onBusy?.(true);
    try {
      offRef.current = await api.onFinished(finish);
      await api.startUninstall({ remove_settings: settings, remove_components: components });
    } catch (e) {
      finish({ ok: false, components: [], error: String(e) });
    }
  };

  if (phase === "done" || phase === "failed") {
    return (
      <div className="absolute inset-x-[30px] bottom-[22px]">
        <div className="text-[22px] font-bold text-white">
          {phase === "done" ? t(lang, "uninstall.doneTitle") : t(lang, "uninstall.failedTitle")}
        </div>
        {error && <div className="mt-1 truncate text-[11.5px] text-gray-500">{error}</div>}
        <div className="mt-4 flex justify-end gap-2.5">
          {phase === "failed" && <GhostButton onClick={() => void api.openLog()}>{t(lang, "done.openLog")}</GhostButton>}
          <PrimaryButton tone="grey" onClick={() => void api.closeWindow()}>
            {t(lang, "done.close")}
          </PrimaryButton>
        </div>
      </div>
    );
  }

  const working = phase === "working";
  return (
    <div className="absolute inset-x-[30px] bottom-[22px]">
      <div className="text-[22px] font-bold text-white">{t(lang, "uninstall.title")}</div>
      <div className="mb-2.5 mt-1 text-[12.5px] text-gray-400">{t(lang, "uninstall.body")}</div>
      <Check checked={settings} onChange={setSettings} disabled={working}>
        {t(lang, "uninstall.settings")}
      </Check>
      <Check checked={components} onChange={setComponents} disabled={working}>
        {t(lang, "uninstall.components")}
      </Check>
      <div className="mt-2 flex justify-end gap-2.5">
        <GhostButton disabled={working} onClick={onCancel ?? (() => void api.closeWindow())}>
          {t(lang, "uninstall.cancel")}
        </GhostButton>
        <PrimaryButton tone="grey" disabled={working} onClick={() => void start()}>
          {working ? t(lang, "uninstall.working") : t(lang, "uninstall.confirm")}
        </PrimaryButton>
      </div>
    </div>
  );
}
