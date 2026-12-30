import { useEffect } from "react";
import { useSettingsStore } from "../features/settings/useSettingsStore";
import { useWhatsNewStore } from "../features/whatsNew/useWhatsNewStore";
import { useAskFormat } from "../features/askFormat/useAskFormat";
import { useAppUpdateStore } from "../features/appUpdate/useAppUpdateStore";

/** The format window is shown (a link waits in the ask queue). */
export const formatWindowOpen = (): boolean => useAskFormat.getState().queue.length > 0;

/** What's new or the new-version window is shown. */
const noticeOpen = (): boolean => useWhatsNewStore.getState().open || useAppUpdateStore.getState().phase !== "idle";

/** What's new, the new-version window, the import preview and the format window open above the
 * settings window and take the keys first. */
export const layerAboveSettingsOpen = (): boolean =>
  noticeOpen() || useSettingsStore.getState().importPreview !== null || formatWindowOpen();

/** Ctrl+, opens the settings window; Escape closes it (unless a window above it takes the key). */
export function useSettingsShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const store = useSettingsStore.getState();
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key === ",") {
        e.preventDefault();
        // Opened under What's new or the format window it would be hidden until they close.
        const coveredBy = noticeOpen() || formatWindowOpen();
        if (!store.open && !coveredBy) store.openSettings();
        return;
      }
      if (e.key !== "Escape" || !store.open) return;
      // What's new, the format window and the import preview open above the settings window: Escape closes those first.
      if (noticeOpen() || formatWindowOpen()) return;
      if (store.importPreview) {
        store.cancelImport();
        return;
      }
      store.close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
