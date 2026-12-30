import type { DownloadItem } from "../types";

/** The label of a finished download: skipped by the download archive or a trial (no file), or completed. */
export const completedStatusKey = (item: Pick<DownloadItem, "skipped">): string =>
  item.skipped === "archive"
    ? "gridView.status.archived"
    : item.skipped === "dryRun"
      ? "gridView.status.dryRun"
      : "gridView.status.completed";

/** The toast for a finished download: an archive skip wrote no file, so it must not say "finished". */
export const completedNoticeKey = (item: Pick<DownloadItem, "skipped">): string =>
  item.skipped === "archive"
    ? "notification.messages.downloadSkippedArchive"
    : item.skipped === "dryRun"
      ? "notification.messages.trialFinished"
      : "notification.messages.downloadFinished";

/** Why a download failed, for the user: a translated reason, or a plain "failed" when no rule
 * translated yt-dlp's own line (that line stays in the log). */
export const errorReason = (item: Pick<DownloadItem, "error" | "rawError">, t: (key: string) => string): string =>
  !item.error || item.error === item.rawError ? t("notification.messages.downloadFailed") : item.error;
