import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { ipc } from "../../lib/ipc";
import type { AppState } from "../../state/appState";
import { useMenuStore, type ClipboardDecision } from "../../store/useMenu";

const toAllowed = (decision: ClipboardDecision | null): boolean | null =>
  decision === null ? null : decision === "allow";

// Must be kept in sync with CLIPBOARD_WHITELIST in src-tauri/src/services/clipboard_service.rs
const CLIPBOARD_WHITELIST = ["youtube.com", "youtu.be", "soundcloud.com", "vimeo.com", "tiktok.com"];

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

type Notify = (message: string, type?: "success" | "error" | "warning") => void;

type ClipboardFlowState = {
  clipboardPromptShownRef: MutableRefObject<boolean>;
  clipboardAutoAllowedRef: MutableRefObject<boolean | null>;
  clipboardUnsubRef: MutableRefObject<(() => void) | null>;
  clipboardEnabledRef: MutableRefObject<boolean>;
  backgroundClipboardRef: MutableRefObject<boolean>;
  syncingRef: MutableRefObject<boolean>;
  clipboardPromptOpen: boolean;
  setClipboardPromptOpen: Dispatch<SetStateAction<boolean>>;
  clipboardPendingUrl: string | null;
  setClipboardPendingUrl: Dispatch<SetStateAction<string | null>>;
  clipboardQueueRef: MutableRefObject<string[]>;
};

export const useClipboardFlow = ({ clipboardEnabled }: { clipboardEnabled: boolean }): ClipboardFlowState => {
  const clipboardPromptShownRef = useRef<boolean>(false);
  // The approval decision is remembered across restarts (menu store → backend preferences) and is
  // only cleared from the Clipboard menu ("reset-clipboard-decision").
  const clipboardAutoAllowedRef = useRef<boolean | null>(toAllowed(useMenuStore.getState().clipboardDecision));
  const clipboardUnsubRef = useRef<(() => void) | null>(null);
  const clipboardEnabledRef = useRef<boolean>(clipboardEnabled);
  const backgroundClipboardRef = useRef<boolean>(false);
  const syncingRef = useRef(false);
  const [clipboardPromptOpen, setClipboardPromptOpen] = useState(false);
  const [clipboardPendingUrl, setClipboardPendingUrl] = useState<string | null>(null);
  const clipboardQueueRef = useRef<string[]>([]);

  useEffect(
    () =>
      useMenuStore.subscribe(state => {
        clipboardAutoAllowedRef.current = toAllowed(state.clipboardDecision);
      }),
    []
  );

  useEffect(() => {
    clipboardPromptShownRef.current = false;
    clipboardEnabledRef.current = clipboardEnabled;
  }, [clipboardEnabled]);

  return {
    clipboardPromptShownRef,
    clipboardAutoAllowedRef,
    clipboardUnsubRef,
    clipboardEnabledRef,
    backgroundClipboardRef,
    syncingRef,
    clipboardPromptOpen,
    setClipboardPromptOpen,
    clipboardPendingUrl,
    setClipboardPendingUrl,
    clipboardQueueRef
  };
};

export const useClipboardBackgroundSync = ({
  flow,
  setField
}: {
  flow: ClipboardFlowState;
  setField: SetField;
}) => {
  useEffect(() => {
    const syncBackground = (enabled: boolean) => {
      flow.backgroundClipboardRef.current = Boolean(enabled);
      if (flow.syncingRef.current) return;
      flow.syncingRef.current = true;
      if (enabled !== flow.clipboardEnabledRef.current) {
        flow.clipboardEnabledRef.current = enabled;
        setField("clipboardEnabled", enabled);
      }
      flow.syncingRef.current = false;
      if (!flow.clipboardEnabledRef.current && !flow.backgroundClipboardRef.current) {
        flow.clipboardPromptShownRef.current = false;
      }
    };
    ipc.getBackgroundClipboardStatus?.().then(res => syncBackground(res?.enabled ?? false)).catch(() => { });
    const offStatus = ipc.onClipboardStatus?.(syncBackground);
    return () => {
      offStatus?.();
    };
  }, [setField]);
};

export const useClipboardSubscription = ({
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
  startDownloadFromUrl: (targetUrl: string, providedId?: string) => Promise<void>;
  setField: SetField;
  t: (key: string) => string;
}) => {
  useEffect(() => {
    flow.clipboardUnsubRef.current?.();
    flow.clipboardUnsubRef.current = ipc.onClipboard?.(async url => {
      const clean = (url || "").trim();
      if (!clean) return;
      const allowForeground = flow.clipboardEnabledRef.current;
      const allowBackground = flow.backgroundClipboardRef.current;
      if (!allowForeground && !allowBackground) return;

      setUrlWithHistory(clean);
      notify(t("notification.messages.clipboardCaptured"));

      if (flow.clipboardAutoAllowedRef.current === null) {
        if (!flow.clipboardPromptOpen) {
          flow.setClipboardPromptOpen(true);
          ipc.focusMainWindow?.();
        }
        flow.clipboardPromptShownRef.current = true;
        flow.clipboardQueueRef.current = [...flow.clipboardQueueRef.current, clean];
        if (!flow.clipboardPendingUrl) {
          flow.setClipboardPendingUrl(clean);
        }
        return;
      }

      if (flow.clipboardAutoAllowedRef.current) {
        await startDownloadFromUrl(clean);
        setField("url", "");
      } else {
        setField("url", "");
      }
    }) as any;
    return () => {
      flow.clipboardUnsubRef.current?.();
      flow.clipboardUnsubRef.current = null;
    };
  }, [notify, setUrlWithHistory, startDownloadFromUrl]);
};

export const useClipboardWatchLifecycle = ({
  flow,
  clipboardEnabled
}: {
  flow: ClipboardFlowState;
  clipboardEnabled: boolean;
}) => {
  // On mount the UI state is still the default (off) while the backend may already have restored a
  // remembered watcher; stopping it here would undo that, so the first run only starts, never stops.
  const firstRunRef = useRef(true);
  useEffect(() => {
    const firstRun = firstRunRef.current;
    firstRunRef.current = false;
    if (clipboardEnabled) {
      ipc.startClipboardWatch?.({ whitelist: CLIPBOARD_WHITELIST, source: "ui" });
    } else if (!firstRun) {
      ipc.stopClipboardWatch?.({ source: "ui" });
      flow.backgroundClipboardRef.current = false;
      flow.clipboardEnabledRef.current = false;
      flow.setClipboardPromptOpen(false);
      flow.setClipboardPendingUrl(null);
      flow.clipboardQueueRef.current = [];
    }
  }, [clipboardEnabled]);
};

export const useClipboardApprovalActions = ({
  flow,
  startDownloadFromUrl,
  setField
}: {
  flow: ClipboardFlowState;
  startDownloadFromUrl: (targetUrl: string, providedId?: string) => Promise<void>;
  setField: SetField;
}) => {
  const handleClipboardApprove = useCallback(async () => {
    flow.clipboardAutoAllowedRef.current = true;
    useMenuStore.getState().setClipboardDecision("allow");
    flow.setClipboardPromptOpen(false);
    const queue = [...flow.clipboardQueueRef.current];
    flow.clipboardQueueRef.current = [];
    flow.setClipboardPendingUrl(null);
    for (const url of queue) {
      await startDownloadFromUrl(url);
    }
  }, [startDownloadFromUrl]);

  const handleClipboardReject = useCallback(() => {
    flow.clipboardAutoAllowedRef.current = false;
    useMenuStore.getState().setClipboardDecision("deny");
    flow.setClipboardPromptOpen(false);
    flow.setClipboardPendingUrl(null);
    flow.clipboardQueueRef.current = [];
    setField("url", "");
  }, []);

  return {
    handleClipboardApprove,
    handleClipboardReject
  };
};

export type { ClipboardFlowState };
