import type { MutableRefObject } from "react";
import type { AppState, ModalKey } from "../../state/appState";
import type { DownloadItem } from "../../types";
import type { Profile } from "../../lib/ipc/types";
import { useDownloadActions } from "./useDownloadActions";
import { useDownloadLifecycle } from "./useDownloadLifecycle";
import { useDownloadNotifications } from "./useDownloadNotifications";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

type PushNotification = (notification: {
  id?: string;
  message: string;
  type: "success" | "error" | "warning";
  placement?: "top" | "bottom";
  durationMs?: number;
}) => void;

type UseDownloadLifecycleOrchestratorParams = {
  items: DownloadItem[];
  displayItems: DownloadItem[];
  viewMode: AppState["viewMode"];
  terminalSelectedId: AppState["terminalSelectedId"];
  setField: SetField;
  setDownloadStats: (active: number, paused: number, errorCount: number, total: number) => void;
};

type UseDownloadActionsOrchestratorParams = {
  state: AppState;
  items: DownloadItem[];
  activeProfile: Profile | null;
  outputDir: string;
  defaultOutput: string;
  smartMode: boolean;
  profiles: Profile[];
  metaThumb: string | null;
  metaDisplayTitle: string;
  t: (key: string) => string;
  pushNotification: PushNotification;
  upsertItem: (item: Partial<DownloadItem> & { id: string }) => void;
  removeItem: (id: string) => void;
  ignoredIds: MutableRefObject<Set<string>>;
  openModal: (modal: ModalKey) => void;
  closeModal: (modal: ModalKey) => void;
  notify: (message: string, type?: "success" | "error" | "warning") => void;
  setField: SetField;
};

export const useDownloadLifecycleOrchestrator = ({
  items,
  displayItems,
  viewMode,
  terminalSelectedId,
  setField,
  setDownloadStats
}: UseDownloadLifecycleOrchestratorParams) => {
  useDownloadLifecycle({
    items,
    displayItems,
    viewMode,
    terminalSelectedId,
    setField,
    setDownloadStats
  });
};

export const useDownloadNotificationsOrchestrator = ({
  pushNotification
}: {
  pushNotification: PushNotification;
}) => useDownloadNotifications({ pushNotification });

export const useDownloadActionsOrchestrator = ({
  state,
  items,
  activeProfile,
  outputDir,
  defaultOutput,
  smartMode,
  profiles,
  metaThumb,
  metaDisplayTitle,
  t,
  pushNotification,
  upsertItem,
  removeItem,
  ignoredIds,
  openModal,
  closeModal,
  notify,
  setField
}: UseDownloadActionsOrchestratorParams) =>
  useDownloadActions({
    state,
    items,
    activeProfile,
    outputDir,
    defaultOutput,
    smartMode,
    profiles,
    metaThumb,
    metaDisplayTitle,
    t,
    pushNotification,
    upsertItem,
    removeItem,
    ignoredIds,
    openModal,
    closeModal,
    notify,
    setField
  });

export function DownloadOrchestrator() {
  return null;
}

