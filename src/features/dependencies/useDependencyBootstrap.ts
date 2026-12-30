import { useCallback, useEffect, useRef } from "react";
import { TOOL_DISPLAY_NAMES, problemsOf, shouldAutoOpen } from "./dependencyModel";
import { useDependencyStore } from "./useDependencyStore";

type PushNotification = (notification: { message: string; type: "success" | "error" | "warning" }) => void;

type Params = {
  clipboardPromptOpen: boolean;
  pushNotification: PushNotification;
  t: (key: string) => string;
};

/**
 * Scans the tools once at start-up and opens the install dialog once per run when there is a
 * problem the user has not dismissed. Waits for the clipboard prompt to close first, so the two
 * dialogs never stack. Returns the dialog's install action, which reports each tool's outcome.
 */
export function useDependencyBootstrap({ clipboardPromptOpen, pushNotification, t }: Params) {
  const scan = useDependencyStore(s => s.scan);
  const dismissed = useDependencyStore(s => s.dismissed);
  const dismissedLoaded = useDependencyStore(s => s.dismissedLoaded);
  const autoOpenDecidedRef = useRef(false);

  useEffect(() => {
    useDependencyStore.getState().rescan(false);
  }, []);

  useEffect(() => {
    if (autoOpenDecidedRef.current || !scan || !dismissedLoaded || clipboardPromptOpen) return;
    autoOpenDecidedRef.current = true;
    const store = useDependencyStore.getState();
    if (!store.dialogOpen && shouldAutoOpen(problemsOf(scan.tools), dismissed)) store.openDialog();
    useDependencyStore.setState({ startupDecided: true });
  }, [scan, dismissed, dismissedLoaded, clipboardPromptOpen]);

  const install = useCallback(async () => {
    const outcomes = await useDependencyStore.getState().install();
    for (const outcome of outcomes) {
      if (outcome.ok) {
        pushNotification({
          message: t("notification.deps.installed").replace("{tool}", TOOL_DISPLAY_NAMES[outcome.tool]),
          type: "success"
        });
      } else if (outcome.error !== "cancelled") {
        // A cancel is the user's own choice; it is shown in the dialog row, not as a failure toast.
        pushNotification({ message: t("notification.deps.failed"), type: "error" });
      }
    }
  }, [pushNotification, t]);

  return { install };
}
