import { motion } from "framer-motion";
import { useRef, useState } from "react";
import {
  Menu,
  Music2,
  Pause,
  Play,
  X
} from "lucide-react";
import { DownloadItem } from "../types";
import { ProgressBar } from "./ProgressBar";
import { MenuItem } from "./MenuItem";
import { getDownloadMenuActions } from "../lib/downloadMenu/getDownloadMenuActions";
import { useFollow } from "../features/follow/followStore";
import { Popover } from "./ui/Popover";
import { useI18n } from "../hooks/useI18n";
import { completedStatusKey, errorReason } from "../utils/downloadStatus";
import { isSafeThumbUrl } from "../utils/url";
import { ArcFallLoader } from "./brand/ArcFallLoader";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { isQueueBusy } from "../features/dependencies/dependencyModel";
import { useDownloads } from "../store/useDownloads";
import { useSettingsStore } from "../features/settings/useSettingsStore";
import { CookieBrowserMenu, type ChosenCookieBrowser } from "./app/CookieBrowserMenu";
import { isAudioFormat } from "../lib/downloadFormat";
import { useCardFinish, type FinishDecor } from "../features/decor/useCardFinish";
import { BarGlint, CardEdgeGlow, DoneSparks } from "./decor/CardFinish";
import { useStartScheduleStore } from "../features/startSchedule/useStartScheduleStore";
import { holdOf, holdText } from "../features/startSchedule/scheduleModel";
import type { Language } from "../i18n/translations";

interface Props {
  item: DownloadItem;
  onCancel: (id: string) => void;
  onRestart?: (item: DownloadItem) => void;
  /** "Retry with cookies"; `browser` when the card's profile had none and one was just picked. */
  onRetryWithCookies?: (item: DownloadItem, browser?: ChosenCookieBrowser) => void;
  /** "Pick a format" on a card that failed for its format: opens the format window. */
  onPickFormat?: (item: DownloadItem) => void;
  onUpdateAndRetry?: (item: DownloadItem) => Promise<void> | void;
  onCopyUrl?: (url: string) => void;
  onNavigate?: (url: string) => void;
  onTogglePause?: (item: DownloadItem) => void;
  onViewLog?: (item: DownloadItem) => void;
  onOpenLocation?: (path: string) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onDryRun?: (item: DownloadItem) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  onPlayStream?: (item: DownloadItem) => void;
  /** The day, read once by the grid; null or absent: no finish sparkle. */
  decor?: FinishDecor | null;
}

export function DownloadCard({
  item,
  onCancel,
  onRestart,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry,
  onCopyUrl,
  onNavigate,
  onTogglePause,
  onViewLog,
  onOpenLocation,
  onCopyCommand,
  onDryRun,
  onDeleteFile,
  onPlayStream,
  decor = null
}: Props) {
  const { t, lang } = useI18n();

  const [open, setOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const cookieRetryRef = useRef<HTMLButtonElement>(null);
  const [browserMenuOpen, setBrowserMenuOpen] = useState(false);
  // "Update and retry": the scan and install it runs, and whether other cards keep the install off.
  const [updatePending, setUpdatePending] = useState(false);
  const depsInstalling = useDependencyStore(s => s.installing);
  const othersBusy = useDownloads(s => isQueueBusy(s.items.filter(i => i.id !== item.id).map(i => i.status)));
  const trackRef = useRef<HTMLDivElement>(null);
  const finish = useCardFinish(item, decor);
  // The card's own profile (not the one shown): it is the one the retry changes.
  const cardProfile = useSettingsStore(s => s.view?.profiles.find(p => p.id === item.profileId));

  const isDone = item.status === "completed";
  const isError = item.status === "error";
  const isCancelled = item.status === "cancelled";
  const isPaused = !!item.paused;
  const isMetadata = item.status === "metadata";
  // Held back by the start schedule: waiting for its window, or paused when it closed.
  const gate = useStartScheduleStore(s => s.gate);
  const hold = holdOf(item, gate);

  const progressValue = isMetadata ? 100 : item.percent || 0;
  const progressColor = isError || isCancelled
    ? "var(--state-err)"
    : hold
      ? "var(--state-info)"
    : isPaused
      ? "var(--state-pause)"
      : isMetadata
        ? "var(--state-info)"
        : "var(--state-ok)";
  const progressWave = (isPaused && !hold) || isError;
  // const progressBg = "var(--bg-card)";
  const progressBg = isError || isCancelled
    ? "var(--err-bg)"
    : isPaused && !hold
      ? "var(--warn-bg)"
      : "var(--bg-card)";

  const statusText = isCancelled
    ? t("gridView.status.cancelled")
    : isError
      ? t("gridView.status.failed")
    : isDone
      ? t(completedStatusKey(item))
      : hold
        ? holdText(hold, Date.now(), lang as Language, t)
      : isPaused
        ? t("gridView.status.paused")
        : isMetadata
          ? (item.title && item.title !== "~" ? item.title : "~")
          : item.sections && progressValue < 1
            ? t("gridView.status.cutting")
            : `${Math.floor(progressValue)}%`;

  const displayTitle = isMetadata
    ? (item.title && item.title !== "~" ? item.title : "~")
    : (item.title && item.title !== "~" ? item.title : t("gridView.unknownTitle"));

  const menuActions = getDownloadMenuActions(
    item,
    t,
    {
      onTogglePause,
      onRestart,
      onCopyUrl,
      onNavigate,
      onRemove: onCancel,
      onViewLog,
      onOpenLocation,
      onCopyCommand,
      onDryRun,
      onDeleteFile,
      onPlayStream,
      onFollowChannel: (url: string) => useFollow.getState().openAdd(url)
    }
  );

  return (
    <>
      {/* CARD */}
      <motion.div
        layout
        className="relative bg-[var(--bg-card)] border border-[var(--line)] rounded-xl w-[250px] flex flex-col shrink-0 shadow-[0_12px_32px_rgba(0,0,0,0.45)] hover:-translate-y-1 transition-transform duration-200"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
      >
        <CardEdgeGlow run={finish.run} tone={finish.tone} />

        {/* Thumbnail */}
        <div className="relative bg-[var(--bg-deep)] aspect-video overflow-hidden rounded-t-xl">
          {isMetadata ? (
            <div className="h-full w-full flex flex-col items-center justify-center gap-2 text-[var(--accent)]">
              <ArcFallLoader size={30} />
              <span className="text-xs text-[var(--text-icon)]">{t("gridView.status.fetchingInfo")}</span>
            </div>
          ) : item.thumb && isSafeThumbUrl(item.thumb) ? (
            <img
              src={item.thumb}
              alt=""
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="h-full w-full flex items-center justify-center text-[var(--accent)]">
              {isAudioFormat(item.format) ? (
                <Music2 size={28} />
              ) : (
                <Play size={28} />
              )}
            </div>
          )}

          {!isDone && !isError && !isCancelled && !isMetadata && (
            <button
              onClick={() => onTogglePause?.(item)}
              className="absolute top-2 right-2 h-8 w-8 rounded-full bg-black/70 text-gray-100 hover:text-white flex items-center justify-center shadow-md"
              aria-label={isPaused ? t("gridView.status.resume") : t("gridView.status.pause")}
            >
              {isPaused ? <Play size={15} /> : <Pause size={15} />}
            </button>
          )}

          {(isDone || isError || isCancelled) && (
            <button
              onClick={() => onCancel(item.id)}
              // Frosted disc: the X stays readable on a bright or busy thumbnail (0.65 keeps it ≥ 3:1 on white).
              className="absolute top-2 right-2 h-8 w-8 rounded-full text-gray-200 hover:text-white flex items-center justify-center bg-[rgb(var(--zinc-900)/0.65)] hover:bg-[rgb(var(--zinc-900)/0.8)] backdrop-blur-[6px] shadow-[inset_0_0_0_1px_rgb(var(--gray-100)/0.08)] transition-colors"
              aria-label={t("gridView.remove")}
            >
              <X size={16} strokeWidth={2.5} />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 px-4 py-3 flex flex-col gap-3">
          <div className="text-sm text-[var(--text-strong)] font-semibold truncate">
            {item.dryRun && <TrialTag label={t("gridView.tag.trial")} />}
            {item.sections && (
              <TrialTag
                label={t(item.sections.items.length === 1 ? "gridView.tag.parts.one" : "gridView.tag.parts").replace("{n}", () =>
                  String(item.sections?.items.length ?? 0)
                )}
              />
            )}
            {displayTitle}
          </div>

          <div className="w-full">
            <div ref={trackRef} className="bg-[var(--bg-field)] rounded-full h-3 overflow-hidden">
              <ProgressBar
                value={progressValue}
                color={progressColor}
                wave={progressWave}
                backgroundColor={progressBg}
              >
                {finish.run > 0 && <BarGlint run={finish.run} tone={finish.tone} />}
              </ProgressBar>
            </div>
            <DoneSparks run={finish.run} tone={finish.tone} anchorRef={trackRef} />
            <div className="mt-1 text-[12px] text-center text-[var(--text-primary)]">
              {statusText}
            </div>
            {isError && item.error && (
              <div
                data-card-error
                title={item.rawError ?? item.error}
                className="mt-1 text-[11px] leading-snug text-center text-[var(--err-muted)] line-clamp-2 break-words"
              >
                {/* No rule translated it: a plain reason here, yt-dlp's own line on hover. */}
                {errorReason(item, t)}
              </div>
            )}
            {isDone && item.tvWarn && (
              <div
                data-card-tv-note
                title={t("downloadCard.tvNote")}
                className="mt-1 text-[11px] leading-snug text-center text-[var(--text-icon)] line-clamp-2 break-words"
              >
                {t("downloadCard.tvNote")}
              </div>
            )}
          </div>

          {isError && item.cookieRetry && cardProfile && onRetryWithCookies && (
            <button
              ref={cookieRetryRef}
              onClick={() =>
                cardProfile.settings.cookiesBrowser === "none" ? setBrowserMenuOpen(true) : onRetryWithCookies(item)
              }
              className="self-center rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5"
            >
              {t("downloadCard.retryWithCookies")}
            </button>
          )}
          <CookieBrowserMenu
            open={browserMenuOpen}
            anchorRef={cookieRetryRef}
            onClose={() => setBrowserMenuOpen(false)}
            onPick={browser => onRetryWithCookies?.(item, browser)}
            placement="top-center"
          />

          {hold && (
            <button
              onClick={() => void useStartScheduleStore.getState().startNow(item.id)}
              className="self-center rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5"
            >
              {t("schedule.startNow")}
            </button>
          )}

          {isError && item.formatPick && onPickFormat && (
            <button
              onClick={() => onPickFormat(item)}
              className="self-center rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5"
            >
              {t("downloadCard.pickFormat")}
            </button>
          )}

          {isError && item.ytdlpUpdate && onUpdateAndRetry && (
            <button
              disabled={updatePending || depsInstalling || othersBusy}
              onClick={async () => {
                setUpdatePending(true);
                try {
                  await onUpdateAndRetry(item);
                } finally {
                  setUpdatePending(false);
                }
              }}
              className="self-center rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5 disabled:opacity-60 disabled:hover:bg-transparent disabled:cursor-default"
            >
              {t(
                updatePending || depsInstalling
                  ? "downloadCard.updating"
                  : othersBusy
                    ? "downloadCard.updateWaits"
                    : "downloadCard.updateAndRetry"
              )}
            </button>
          )}

          {isError && item.componentIssue && (
            <button
              onClick={() => useDependencyStore.getState().openDialog()}
              className="self-center rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5"
            >
              {t("downloadCard.installComponent")}
            </button>
          )}

          <div className="flex items-center justify-between text-xs text-[var(--text-icon)]">
            {/* Time left means nothing once the download ended: yt-dlp's last value is NA or 0:00. */}
            <span>{isDone || isError || isCancelled ? "" : item.eta || item.elapsed || "~"}</span>
            <span>{item.speed || "~"}</span>

            <button
              ref={menuButtonRef}
              onClick={e => {
                e.stopPropagation();
                setOpen(v => !v);
              }}
              className="h-8 w-8 rounded-lg text-[var(--accent)] hover:bg-white/5 flex items-center justify-center"
              aria-label={t("gridView.more")}
            >
              <Menu size={16} />
            </button>
          </div>
        </div>
      </motion.div>

      {/* POPOVER MENU */}
      <Popover
        open={open}
        anchorRef={menuButtonRef}
        onClose={() => setOpen(false)}
        placement="top-center"
        offset={6}
        withArrow
      >
        <div className="w-56 overflow-hidden p-2">
          {menuActions.map(action => (
            action.type === "divider" ? (
              <div key={action.key} className="my-1 h-px bg-white/10" />
            ) : <MenuItem
              key={action.key}
              icon={action.icon}
              label={action.label}
              danger={action.danger}
              className={action.disabled ? "opacity-50 cursor-not-allowed hover:bg-transparent" : "hover:bg-white/5"}
              onClick={() => {
                if (action.disabled) return;
                action.onClick();
                setOpen(false);
              }}
            />
          ))}
        </div>
      </Popover>
    </>
  );
}

/** "Try without downloading": the card is a trial, not a download. */
export function TrialTag({ label }: { label: string }) {
  return (
    <span className="mr-1.5 inline-block rounded border border-[var(--warn-line)] px-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--warn-soft)] align-middle">
      {label}
    </span>
  );
}
