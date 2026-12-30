import type { AppState } from "../../state/appState";
import {
  type ClipboardFlowState,
  useClipboardApprovalActions,
  useClipboardBackgroundSync,
  useClipboardFlow,
  useClipboardSubscription,
  useClipboardWatchLifecycle
} from "./useClipboardFlow";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

type Notify = (message: string, type?: "success" | "error" | "warning") => void;

type StartDownloadFromUrl = (targetUrl: string, providedId?: string) => Promise<void>;

export const useClipboardFlowOrchestrator = ({
  clipboardEnabled
}: {
  clipboardEnabled: boolean;
}): ClipboardFlowState => useClipboardFlow({ clipboardEnabled });

export const useClipboardBackgroundSyncOrchestrator = ({
  flow,
  setField
}: {
  flow: ClipboardFlowState;
  setField: SetField;
}) => {
  useClipboardBackgroundSync({ flow, setField });
};

export const useClipboardSubscriptionOrchestrator = ({
  flow,
  notify,
  setUrlWithHistory,
  startDownloadFromUrl,
  setField,
  t
}: {
  flow: ClipboardFlowState;
  notify: Notify;
  setUrlWithHistory: (next: string) => void;
  startDownloadFromUrl: StartDownloadFromUrl;
  setField: SetField;
  t: (key: string) => string;
}) => {
  useClipboardSubscription({
    flow,
    notify,
    setUrlWithHistory,
    startDownloadFromUrl,
    setField,
    t
  });
};

export const useClipboardWatchLifecycleOrchestrator = ({
  flow,
  clipboardEnabled
}: {
  flow: ClipboardFlowState;
  clipboardEnabled: boolean;
}) => {
  useClipboardWatchLifecycle({ flow, clipboardEnabled });
};

export const useClipboardApprovalActionsOrchestrator = ({
  flow,
  startDownloadFromUrl,
  setField
}: {
  flow: ClipboardFlowState;
  startDownloadFromUrl: StartDownloadFromUrl;
  setField: SetField;
}) =>
  useClipboardApprovalActions({
    flow,
    startDownloadFromUrl,
    setField
  });

export function ClipboardOrchestrator() {
  return null;
}

