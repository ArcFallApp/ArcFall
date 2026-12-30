// "Keep running in the tray when you close the window?", asked once by features that only work
// while ArcFall is open (channel following, the start schedule). Yes turns the setting on; either
// answer counts as asked.
import { createPortal } from "react-dom";
import { useI18n } from "../../hooks/useI18n";
import { useSettingsStore } from "../../features/settings/useSettingsStore";

interface Props {
  message: string;
  /** Called once the user answered: remember it was asked, and stop showing it. */
  onShown: () => void;
}

export function TrayHint({ message, onShown }: Props) {
  const { t } = useI18n();
  const answer = (yes: boolean) => {
    if (yes) void useSettingsStore.getState().updateApp({ closeToTray: true });
    onShown();
  };
  // On the body: a parent that moves or clips (the timer panel) must not carry the dimmed window.
  // data-keep-timer-panel: a click here is not "outside" for the timer panel.
  return createPortal(
    <div data-keep-timer-panel className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[300] no-drag p-4">
      <div role="alertdialog" className="bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-md p-6 space-y-4">
        <p className="text-sm text-gray-200 leading-relaxed">{message}</p>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => answer(false)} className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30">
            {t("follow.no")}
          </button>
          <button type="button" onClick={() => answer(true)} className="px-4 py-2 rounded-lg bg-[var(--accent-fill)] text-white hover:brightness-110">
            {t("follow.yes")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
