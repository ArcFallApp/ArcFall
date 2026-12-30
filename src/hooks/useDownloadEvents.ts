import { MutableRefObject, useCallback, useEffect, useRef } from "react";
import { ipc, DownloadEventPayload, NotifyEventPayload } from "../lib/ipc";
import { forgetInRust } from "../features/downloads/forgetInRust";
import {
  componentForDownloadError,
  componentMessageKey,
  downloadErrorText,
  offersCookieRetry,
  offersYtdlpUpdate,
  ytdlpFromSystem,
  offersFormatPick
} from "../lib/downloadErrorMessage";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { useDecorMoments } from "../features/decor/useDecorMoments";
import { useMenuStore } from "../store/useMenu";
import { useDownloads } from "../store/useDownloads";
import { completedNoticeKey } from "../utils/downloadStatus";
import type { DownloadItem } from "../types";

const AUTO_CLEAR_DELAY_MS = 4000;
// The second look at restored cards: by then the event listeners are up, so a run that ended
// between the first answer and the listeners is not left showing as live.
const RESTORE_RECHECK_MS = 1500;
type DownloadDeps = {
  upsertItem: (item: any) => void;
  removeItem: (id: string) => void;
  pushNotification: (notification: any) => void;
  appendLog: (id: string, line: string) => void;
  t: (key: string, fallback?: string) => string;
};

const TERMINAL_STATUSES = new Set(["completed", "cancelled", "error"]);
// A card restored after a reload in one of these may have moved on while the page was away.
const LIVE_STATUSES = new Set(["pending", "started", "downloading", "processing", "paused", "metadata", "queued"]);
const isUnknownishTitle = (value?: string | null) => {
  const str = String(value || "").trim();
  if (!str || str === "~") return true;
  const lower = str.toLowerCase();
  return lower.startsWith("unknown") || lower === "untitled" || /^https?:\/\//.test(str);
};

export function useDownloadEvents(
  ignoredIds: MutableRefObject<Set<string>>,
  { upsertItem, removeItem, pushNotification, appendLog, t }: DownloadDeps
) {
  const metaRequests = useRef<Set<string>>(new Set());

  // The error part of a card: its message, and which way out it offers (cookies, format, update).
  const errorPatch = useCallback(
    (raw: string | undefined, item: DownloadItem | undefined, dryRun: boolean, url = item?.url) => {
      const componentIssue =
        componentForDownloadError(raw, url, useDependencyStore.getState().scan?.tools ?? null) ?? undefined;
      // What this card's run sent decides the login / cookie messages (not the profile shown now).
      const ctx = {
        cookiesBrowser: item?.cookiesBrowser,
        ytdlpFromSystem: ytdlpFromSystem(useDependencyStore.getState().scan?.tools)
      };
      const error = componentIssue
        ? t(componentMessageKey(componentIssue))
        : (downloadErrorText(raw, ctx, t) ?? raw);
      const cookieRetry = !componentIssue && offersCookieRetry(raw, ctx);
      // A trial takes no format choice.
      const formatPick = !componentIssue && !dryRun && offersFormatPick(raw);
      const ytdlpUpdate = !componentIssue && offersYtdlpUpdate(raw, ctx);
      return { error, rawError: raw, componentIssue, cookieRetry, formatPick, ytdlpUpdate };
    },
    [t]
  );

  // The year's count (Türük's New Year summary): a real file only; Rust counts an id once.
  const recordYear = useCallback((id: string) => {
    try {
      void ipc
        .yearStatsRecord({ id, year: new Date().getFullYear() })
        .then(counted => counted && useDecorMoments.getState().yearStatsChanged())
        .catch(() => {});
    } catch {
      // no bridge (browser preview, tests): the count simply stays as it was
    }
  }, []);

  // Downloads → "Auto-clear completed": the card stays a moment so the finish is visible.
  const scheduleAutoClear = useCallback(
    (id: string) => {
      if (!useMenuStore.getState().autoClearCompleted) return;
      window.setTimeout(() => {
        const current = useDownloads.getState().items.find(i => i.id === id);
        if (current?.status !== "completed") return; // restarted or already removed
        ignoredIds.current.add(id);
        removeItem(id);
        forgetInRust(id);
      }, AUTO_CLEAR_DELAY_MS);
    },
    [ignoredIds, removeItem]
  );

  // After a reload the cards come back from sessionStorage as they were; one that still looks live
  // asks Rust where its run is now (it may have finished or failed while the page was away), and
  // asks once more a moment later, when the listeners are surely up. No notices here: those belong
  // to the live event the page missed; a finish still counts in the year and still auto-clears.
  useEffect(() => {
    // Finished before the reload: their auto-clear timer went with the old page.
    for (const item of useDownloads.getState().items) {
      if (item.status === "completed" && !ignoredIds.current.has(item.id)) scheduleAutoClear(item.id);
    }
    if (!ipc.getDownloadMeta) return;
    const refresh = (late: boolean) => {
      for (const item of useDownloads.getState().items) {
        if (!LIVE_STATUSES.has(item.status) || ignoredIds.current.has(item.id)) continue;
        void refreshOne(item, late);
      }
    };
    const refreshOne = async (item: DownloadItem, late: boolean) => {
      try {
        const meta = await ipc.getDownloadMeta({ id: item.id });
        if (ignoredIds.current.has(item.id)) return;
        const current = useDownloads.getState().items.find(i => i.id === item.id);
        if (!current || !LIVE_STATUSES.has(current.status)) return; // a live event got there first
        if (!meta) {
          // A card the page made just before the reload, whose start Rust never recorded.
          if (late && current.status === "metadata") {
            upsertItem({ id: item.id, status: "error", error: t("notification.messages.couldNotStartDownload") });
          }
          return;
        }
        const next: any = { id: item.id };
        if (meta.status) next.status = meta.status;
        if (typeof meta.percent === "number") next.percent = meta.percent;
        if (typeof meta.paused === "boolean") next.paused = meta.paused;
        // Speed and time left only mean something while the run goes on.
        const stillLive = !meta.status || LIVE_STATUSES.has(meta.status);
        if (stillLive && meta.speed) next.speed = meta.speed;
        if (stillLive && meta.eta) next.eta = meta.eta;
        if (meta.title && !isUnknownishTitle(meta.title)) next.title = meta.title;
        if (meta.path) next.localPath = meta.path;
        if (meta.skipped) next.skipped = meta.skipped;
        if (meta.tvWarn === true) next.tvWarn = true;
        if (meta.status === "error") {
          Object.assign(next, errorPatch(meta.error, item, item.dryRun === true));
        }
        upsertItem(next);
        if (meta.status === "completed") {
          if (!meta.skipped && item.dryRun !== true) recordYear(item.id);
          scheduleAutoClear(item.id);
        }
      } catch {
        // This card keeps what it had; its next live event updates it.
      }
    };
    refresh(false);
    const timer = window.setTimeout(() => refresh(true), RESTORE_RECHECK_MS);
    return () => window.clearTimeout(timer);
    // Once, on mount: the cards restored from sessionStorage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const metaAttempts = useRef<Map<string, number>>(new Map());

  const hydrateMeta = useCallback(
    async (payload: DownloadEventPayload) => {
      if (!payload?.id || !ipc.getDownloadMeta) return;
      const id = String(payload.id);
      if (metaRequests.current.has(id)) return;

      const attempts = metaAttempts.current.get(id) ?? 0;
      if (attempts >= 3) return;

      metaRequests.current.add(id);
      try {
        const meta = await ipc.getDownloadMeta({ id });
        if (!meta) return;

        const unknownMetaTitle = isUnknownishTitle(meta.title);
        const next: any = { id };

        if (meta.url) next.url = meta.url;
        if (meta.format) next.format = meta.format;
        if (meta.quality) next.quality = meta.quality;
        if (meta.outputDir) next.outputDir = meta.outputDir;
        if (typeof meta.percent === "number") next.percent = meta.percent;
        if (meta.status) next.status = meta.status;
        if (typeof meta.paused === "boolean") next.paused = meta.paused;
        if (meta.eta) next.eta = meta.eta;
        if (meta.elapsed) next.elapsed = meta.elapsed;
        if (meta.speed) next.speed = meta.speed;
        if (meta.totalSize) next.totalSize = meta.totalSize;
        if (meta.thumb !== undefined) next.thumb = meta.thumb;

        if (!unknownMetaTitle && meta.title) {
          next.title = meta.title;
          metaAttempts.current.delete(id);
        } else {
          metaAttempts.current.set(id, attempts + 1);
        }

        upsertItem(next);
      } finally {
        metaRequests.current.delete(id);
      }
    },
    [upsertItem]
  );

  const ensureMeta = useCallback(
    (payload: DownloadEventPayload) => {
      if (!payload?.id) return;
      const id = String(payload.id);
      if (!isUnknownishTitle(payload.title)) {
        metaAttempts.current.delete(id);
        return;
      }
      hydrateMeta(payload);
      if (payload.status && TERMINAL_STATUSES.has(payload.status as string)) {
        metaAttempts.current.delete(id);
      }
    },
    [hydrateMeta]
  );

  useEffect(() => {
    const offProgress = ipc.onDownload("download:progress", (data: DownloadEventPayload) => {
      if (ignoredIds.current.has(data.id)) return;
      ensureMeta(data);
      const next: any = {
        id: data.id,
        status: "downloading",
        paused: false,
        percent: data.percent
      };
      if (data.url) next.url = data.url;
      if (data.format) next.format = data.format;
      if (data.quality) next.quality = data.quality;
      if (data.outputDir) next.outputDir = data.outputDir;
      if (data.title && !isUnknownishTitle(data.title)) next.title = data.title;
      if (data.thumb != null) next.thumb = data.thumb;
      upsertItem(next);
    });
    const offComplete = ipc.onDownload("download:complete", (data: DownloadEventPayload) => {
      if (ignoredIds.current.has(data.id)) return;
      const next: any = {
        id: data.id,
        status: "completed",
        percent: typeof data.percent === "number" ? data.percent : 100,
        outputDir: data.outputDir,
        localPath: data.path,
        skipped: data.skipped,
        tvWarn: data.tvWarn === true || undefined
      };
      if (data.title && !isUnknownishTitle(data.title)) next.title = data.title;
      if (data.thumb != null) next.thumb = data.thumb;
      upsertItem({
        ...next
      });
      ensureMeta(data);
      // A real file only; Rust checks the meta too.
      if (!data.skipped && !data.dryRun) recordYear(String(data.id));
      pushNotification({
        id: data.id,
        message: t(completedNoticeKey(next)),
        type: "success"
      });
      scheduleAutoClear(String(data.id));
    });

    const offError = ipc.onDownload("download:error", (data: DownloadEventPayload) => {
      if (ignoredIds.current.has(data.id)) return;
      const item = useDownloads.getState().items.find(i => i.id === data.id);
      const url = data.url ?? item?.url;
      // Rust marks a trial's error too (the card may not have seen its status yet).
      const trial = data.dryRun === true || item?.dryRun === true;
      const patch = errorPatch(data.error, item, item?.dryRun === true, url);
      const { error } = patch;
      upsertItem({
        id: data.id,
        status: "error",
        ...patch,
        formatPick: patch.formatPick && !trial,
        ...(data.dryRun === true ? { dryRun: true } : {})
      });
      ensureMeta(data);
      pushNotification({
        id: `${data.id}-err`,
        message: error || (trial ? t("notification.messages.trialFailed") : t("notification.messages.downloadFailed", "Download failed")),
        type: "error"
      });
    });
    const offLog = ipc.onDownload("download:log", (data: DownloadEventPayload) => {
      if (ignoredIds.current.has(data.id)) return;
      if (data.line) appendLog(data.id, data.line);
    });
    const offStatus = ipc.onDownload("download:status", (data: DownloadEventPayload) => {
      if (ignoredIds.current.has(data.id)) return;
      ensureMeta(data);
      const next: any = { id: data.id, status: data.status };
      if (data.url) next.url = data.url;
      if (data.format) next.format = data.format;
      if (data.quality) next.quality = data.quality;
      if (data.outputDir) next.outputDir = data.outputDir;
      if (typeof data.percent === "number") next.percent = data.percent;
      // if (!unknownTitle && data.title != null) next.title = data.title;
      if (data.title && !isUnknownishTitle(data.title)) {
        next.title = data.title;
      }

      if (data.thumb != null) next.thumb = data.thumb;
      // Rust marks a trial on its first status event.
      if (data.dryRun === true) next.dryRun = true;
      if (data.status === "paused") next.paused = true;
      if (data.status === "downloading" || data.status === "started") next.paused = false;
      upsertItem(next);
    });
    return () => {
      offProgress?.();
      offComplete?.();
      offError?.();
      offLog?.();
      offStatus?.();
    };
  }, [ignoredIds, pushNotification, upsertItem, removeItem, appendLog, ensureMeta, errorPatch, recordYear, scheduleAutoClear, t]);

  useEffect(() => {
    const unsubscribe = ipc.onNotify((payload: NotifyEventPayload) => {
      pushNotification({
        id: `${payload.type}-${Date.now()}`,
        message: payload.message,
        type: payload.type
      });
    });

    return () => unsubscribe?.();
  }, [pushNotification]);
}
