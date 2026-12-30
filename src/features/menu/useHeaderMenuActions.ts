import { useCallback, type MutableRefObject } from "react";
import { ipc } from "../../lib/ipc";
import { forgetInRust } from "../downloads/forgetInRust";
import type { DownloadItem } from "../../types";
import type { MenuKey } from "../../config/menus";
import { useMenuStore } from "../../store/useMenu";
import { useDependencyStore } from "../dependencies/useDependencyStore";
import { useWhatsNewStore } from "../whatsNew/useWhatsNewStore";
import { useAppUpdateStore } from "../appUpdate/useAppUpdateStore";
import { useSettingsStore } from "../settings/useSettingsStore";
import { useStartScheduleStore } from "../startSchedule/useStartScheduleStore";
import { PROJECT_LINKS } from "../../config/projectLinks";

type PushNotification = (notification: {
  id?: string;
  message: string;
  type: "success" | "error" | "warning";
  placement?: "top" | "bottom";
  durationMs?: number;
}) => void;

type Notify = (message: string, type?: "success" | "error" | "warning") => void;

type UseHeaderMenuActionsParams = {
  items: DownloadItem[];
  outputDir: string;
  removeItem: (id: string) => void;
  ignoredIds: MutableRefObject<Set<string>>;
  upsertItem: (item: Partial<DownloadItem> & { id: string }) => void;
  notify: Notify;
  pushNotification: PushNotification;
  setOpenMenu: (menu: MenuKey | null) => void;
  setLanguage: (lang: "english" | "turkish") => void;
  handleRestartErrors: () => Promise<void>;
  t: (key: string) => string;
};

export const useHeaderMenuActions = ({
  items,
  outputDir,
  removeItem,
  ignoredIds,
  upsertItem,
  notify,
  pushNotification,
  setOpenMenu,
  setLanguage,
  handleRestartErrors,
  t
}: UseHeaderMenuActionsParams) => {
  const openLibrary = async () => {
    const target = outputDir || (await ipc.getDefaultOutput());
    if (target) {
      try {
        await ipc.revealPath({ path: target });
      } catch {
        await ipc.openPath({ path: target });
      }
      return;
    }
    pushNotification({
      id: `lib-${Date.now()}`,
      message: t("notification.messages.noOutputFolder"),
      type: "error"
    });
  };

  const notifyBulkOutcome = useCallback(
    (succeeded: number, total: number, keys: { all: string; partial: string; none: string }) => {
      if (succeeded === total) {
        notify(t(keys.all));
        return;
      }
      if (succeeded === 0) {
        notify(t(keys.none), "error");
        return;
      }
      const message = t(keys.partial)
        .replace("{succeeded}", String(succeeded))
        .replace("{total}", String(total));
      notify(message, "warning");
    },
    [notify, t]
  );

  const handlePauseAllDownloads = useCallback(async () => {
    const activeStatuses = new Set(["pending", "started", "downloading", "processing", "metadata", "queued"]);
    const targets = items.filter(i => activeStatuses.has(i.status) && !i.paused);
    if (!targets.length) {
      notify(t("notification.messages.pause.noActiveDownloads"), "warning");
      return;
    }
    const results = await Promise.allSettled(
      targets.map(async it => {
        const ok = await ipc.pauseDownload?.({ id: it.id });
        if (ok) {
          upsertItem({ id: it.id, paused: true, status: "paused" });
        }
        return ok;
      })
    );
    const succeeded = results.filter(r => r.status === "fulfilled" && r.value).length;
    setOpenMenu(null);
    notifyBulkOutcome(succeeded, targets.length, {
      all: "notification.messages.pause.pausedDownloads",
      partial: "notification.messages.pause.partialSuccess",
      none: "notification.messages.pause.allFailed"
    });
  }, [items, notify, upsertItem, setOpenMenu, notifyBulkOutcome, t]);

  const handleResumeAllDownloads = useCallback(async () => {
    // Downloads the start schedule paused wait for their window: resuming one card is "start
    // now", but a bulk resume must not hand every night-only download that permission.
    const held = new Set(useStartScheduleStore.getState().gate.schedulePaused);
    const targets = items.filter(i => (i.status === "paused" || i.paused) && !held.has(i.id));
    if (!targets.length) {
      notify(t("notification.messages.resume.pausedDownloads"), "warning");
      return;
    }
    const results = await Promise.allSettled(
      targets.map(async it => {
        const ok = await ipc.resumeDownload?.({ id: it.id });
        if (ok) {
          // The backend announces the real status (downloading, queued or fetching info).
          upsertItem({ id: it.id, paused: false });
        }
        return ok;
      })
    );
    const succeeded = results.filter(r => r.status === "fulfilled" && r.value).length;
    setOpenMenu(null);
    notifyBulkOutcome(succeeded, targets.length, {
      all: "notification.messages.resumed.paused",
      partial: "notification.messages.resumed.partialSuccess",
      none: "notification.messages.resumed.allFailed"
    });
  }, [items, notify, upsertItem, setOpenMenu, notifyBulkOutcome, t]);

  const handleCancelAllDownloads = useCallback(async () => {
    const activeStatuses = new Set(["pending", "started", "downloading", "processing", "metadata", "queued"]);
    const targets = items.filter(it => activeStatuses.has(it.status));
    if (!targets.length) {
      setOpenMenu(null);
      return;
    }
    const results = await Promise.allSettled(
      targets.map(async it => {
        const ok = await ipc.cancelDownload?.({ id: it.id });
        if (ok) {
          upsertItem({ id: it.id, status: "cancelled" });
        }
        return ok;
      })
    );
    const succeeded = results.filter(r => r.status === "fulfilled" && r.value).length;
    setOpenMenu(null);
    notifyBulkOutcome(succeeded, targets.length, {
      all: "notification.messages.cancelled.allDownloads",
      partial: "notification.messages.cancelled.partialSuccess",
      none: "notification.messages.cancelled.allFailed"
    });
  }, [items, upsertItem, setOpenMenu, notifyBulkOutcome]);

  const handleRestartFailedDownloads = useCallback(async () => {
    const hasErrors = items.some(i => i.status === "error");
    if (!hasErrors) {
      notify(t("notification.messages.restart.failedDownloads"), "warning");
      return;
    }
    await handleRestartErrors();
    setOpenMenu(null);
  }, [items, notify, handleRestartErrors, setOpenMenu]);

  const handleMenuItemSelect = useCallback(
    (id: string) => {
      if (id === "pause-all-downloads") {
        handlePauseAllDownloads();
      } else if (id === "resume-all-downloads") {
        handleResumeAllDownloads();
      } else if (id === "restart-all-failed-downloads") {
        handleRestartFailedDownloads();
      } else if (id === "clear-all-downloads") {
        // Only finished cards go; running ones stay, "Cancel All" stops them.
        // Every removed id is ignored so a late event cannot bring its card back.
        const finished = new Set(["completed", "error", "cancelled"]);
        const targets = items.filter(it => finished.has(it.status));
        setOpenMenu(null);
        if (!targets.length) {
          notify(t("notification.messages.cleared.nothingFinished"), "warning");
          return;
        }
        targets.forEach(it => {
          ignoredIds.current.add(it.id);
          removeItem(it.id);
          forgetInRust(it.id);
        });
        notify(t("notification.messages.cleared.downloads"));
      } else if (id === "cancel-all-downloads") {
        handleCancelAllDownloads();
      } else if (id === "minimize-to-tray") {
        ipc.windowAction?.("minimize");
        setOpenMenu(null);
      } else if (id === "exit") {
        // File > Exit always quits; the close button is the one that may go to the tray.
        ipc.windowAction?.("quit");
        setOpenMenu(null);
      } else if (id === "reset-clipboard-decision") {
        useMenuStore.getState().setClipboardDecision(null);
        notify(t("notification.messages.clipboardDecisionReset"));
        setOpenMenu(null);
      } else if (id === "whats-new") {
        useWhatsNewStore.getState().openAll();
        setOpenMenu(null);
      } else if (id === "check-updates") {
        setOpenMenu(null);
        void useAppUpdateStore.getState().checkNow(notify, t);
      } else if (id === "settings") {
        useSettingsStore.getState().openSettings();
        setOpenMenu(null);
      } else if (id === "about") {
        useSettingsStore.getState().openSettings({ section: "about" });
        setOpenMenu(null);
      } else if (id === "project-page") {
        // Opened in the browser by the exact-match allowlist (see config/projectLinks).
        window.open(PROJECT_LINKS.repo, "_blank");
        setOpenMenu(null);
      } else if (id === "export-profile") {
        useSettingsStore.getState().openSettings({ section: "profiles" });
        setOpenMenu(null);
      } else if (id === "import-profile") {
        // The file dialog opens over the Profiles section, where the preview will appear.
        useSettingsStore.getState().openSettings({ section: "profiles" });
        void useSettingsStore.getState().pickImport();
        setOpenMenu(null);
      } else if (id === "open-app-folder") {
        setOpenMenu(null);
        void ipc.openAppDataDir().then(ok => {
          if (!ok) notify(t("notification.messages.appFolderFailed"), "error");
        });
      } else if (id === "dependencies") {
        useDependencyStore.getState().openDialog();
        setOpenMenu(null);
      } else if (id === "reset-dependency-decision") {
        useDependencyStore.getState().resetDismissed();
        notify(t("notification.messages.dependencyDecisionReset"));
        setOpenMenu(null);
      } else if (id === "english" || id === "turkish") {
        setLanguage(id);
        setOpenMenu(null);
      } else {
        setOpenMenu(null);
      }
    },
    [
      handlePauseAllDownloads,
      handleResumeAllDownloads,
      handleRestartFailedDownloads,
      handleCancelAllDownloads,
      items,
      notify,
      setOpenMenu,
      removeItem,
      ignoredIds,
      setLanguage,
      pushNotification,
      t
    ]
  );

  return {
    openLibrary,
    handleMenuItemSelect
  };
};
