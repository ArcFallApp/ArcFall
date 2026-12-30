import { useEffect } from "react";
import { useDependencyStore } from "../dependencies/useDependencyStore";
import { useWhatsNewStore } from "../whatsNew/useWhatsNewStore";
import { useAppUpdateStore } from "./useAppUpdateStore";

/** The startup update check runs once What's new and the dependency dialog have had their turn
 * and are closed, so the windows never open over each other. */
export function useAppUpdateStartup() {
  const whatsNewDone = useWhatsNewStore(s => s.startupDone && !s.open);
  const depsDone = useDependencyStore(s => s.startupDecided && !s.dialogOpen);
  useEffect(() => {
    if (whatsNewDone && depsDone) void useAppUpdateStore.getState().runStartup();
  }, [whatsNewDone, depsDone]);
}
