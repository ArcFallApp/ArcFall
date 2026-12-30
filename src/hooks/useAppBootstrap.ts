import { useEffect } from "react";
import { ipc } from "../lib/ipc";
import { AppState } from "../state/appState";
import { reportError } from "../lib/errorHandler";
import { useMenuStore } from "../store/useMenu";
import { useSettingsStore } from "../features/settings/useSettingsStore";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

/**
 * Start-up reads: the app version, the profiles and app settings (the settings store copies the
 * language and "clear finished" into the menu store) and the "Start with Windows" state.
 */
export function useAppBootstrap(setField: SetField) {
  useEffect(() => {
    ipc
      .getVersion()
      .then((res: string | undefined) => setField("version", res || ""))
      .catch(err => reportError(err, { source: "ipc", info: "getVersion" }));
    void useSettingsStore.getState().load();
    ipc
      .getAutoStart()
      .then(value => useMenuStore.getState().loadAutoStart(Boolean(value)))
      .catch(err => reportError(err, { source: "ipc", info: "getAutoStart" }));
  }, [setField]);
}
