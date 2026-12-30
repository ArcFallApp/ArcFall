import { useEffect, useRef } from "react";
import { ipc } from "../lib/ipc";
import { reportError } from "../lib/errorHandler";
import { useMenuStore } from "../store/useMenu";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { useWhatsNewStore } from "../features/whatsNew/useWhatsNewStore";
import type { AppState } from "../state/appState";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

/**
 * Keeps sortAscending, the clipboard approval decision and the dismissed
 * dependency problems across restarts
 * (stored under `preferences` in the backend store). View mode is deliberately not persisted.
 * Nothing is written until the stored values have been loaded, so the defaults never overwrite them.
 * Smart Mode's switch is an app setting (useSettingsStore), not a preference.
 */
export function usePreferencePersistence(
  state: Pick<AppState, "sortAscending">,
  setField: SetField
) {
  const loadedRef = useRef(false);
  const lastSavedRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    ipc
      .getStoredPreferences()
      .then(prefs => {
        if (cancelled) return;
        if (typeof prefs.sortAscending === "boolean") setField("sortAscending", prefs.sortAscending);
        useMenuStore.getState().loadClipboardDecision(prefs.clipboardDecision ?? null);
        useDependencyStore.getState().loadDismissed(prefs.dependencyDismissed ?? []);
        useWhatsNewStore.getState().loadSeen(prefs.whatsNewSeen ?? null);
      })
      .catch(err => {
        reportError(err, { source: "ipc", info: "getStoredPreferences" });
        // Unreadable preferences: nothing counts as dismissed, so the start-up prompt still works.
        if (!cancelled) useDependencyStore.getState().loadDismissed([]);
        // "What's new" stays undecided: without the stored version it cannot tell an update from a first run.
      })
      .finally(() => {
        if (!cancelled) loadedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [setField]);

  const { sortAscending } = state;
  useEffect(() => {
    if (!loadedRef.current) return;
    const patch = { sortAscending };
    const key = JSON.stringify(patch);
    if (key === lastSavedRef.current) return;
    lastSavedRef.current = key;
    ipc.setStoredPreferences(patch).catch(err => reportError(err, { source: "ipc", info: "setStoredPreferences" }));
  }, [sortAscending]);
}
