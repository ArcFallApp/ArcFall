import { ReactNode } from "react";
import {
  Pause,
  Play,
  RefreshCw,
  Link as LinkIcon,
  FileText,
  Download as DownloadIcon,
  XCircle,
  Terminal,
  Copy, ExternalLink,
  Trash2,
  MinusCircle,
  MousePointerSquare,
  Tv,
  FlaskConical,
  Cookie,
  ListVideo,
  RefreshCcwDot,
  Wrench,
  Wifi
} from "lucide-react";
import { DownloadItem } from "../../types";
import { isAudioFormat } from "../downloadFormat";
import { channelUrl } from "../../features/follow/channelUrl";

/* -------------------------------------------------
 * Types
 * ------------------------------------------------- */

export type DownloadMenuItemAction = {
  type: "item";
  key: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export type DownloadMenuDividerAction = {
  type: "divider";
  key: string;
};

export type DownloadMenuAction = DownloadMenuItemAction | DownloadMenuDividerAction;

export type DownloadMenuHandlers = {
  onTogglePause?: (item: DownloadItem) => void;
  onRestart?: (item: DownloadItem) => void;
  onCopyUrl?: (url: string) => void;
  onNavigate?: (url: string) => void;
  onRemove?: (id: string) => void;
  onPlayStream?: (item: DownloadItem) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onViewLog?: (item: DownloadItem) => void;
  onOpenLocation?: (path: string) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  /** "Try without downloading" (Expert only: the parent passes it only at that level). */
  onDryRun?: (item: DownloadItem) => void;
  /** The fixes a failed grid card shows as buttons; the list and terminal menus offer them. */
  onRetryWithCookies?: (item: DownloadItem) => void;
  onPickFormat?: (item: DownloadItem) => void;
  onUpdateAndRetry?: (item: DownloadItem) => void;
  onInstallComponent?: () => void;
  /** "Follow channel" on a channel job: opens the add window with the link. */
  onFollowChannel?: (url: string) => void;
  /** yt-dlp is being installed: "Update and retry" says so and waits. */
  updatingYtdlp?: boolean;
};

type MenuPreset = "active" | "paused" | "completed" | "error";

/* -------------------------------------------------
 * Helpers
 * ------------------------------------------------- */

const div = (key: string): DownloadMenuDividerAction => ({ type: "divider", key });

const pushDividerIfNeeded = (actions: DownloadMenuAction[], key: string) => {
  const last = actions[actions.length - 1];
  if (!last || last.type === "divider") return;
  actions.push(div(key));
};

const act = (a: Omit<DownloadMenuItemAction, "type">): DownloadMenuItemAction => ({
  type: "item",
  ...a
});

/** Finished, failed or cancelled cards only: runs the link through yt-dlp with --simulate. */
const pushDryRun = (actions: DownloadMenuAction[], item: DownloadItem, t: (key: string) => string, h: DownloadMenuHandlers) => {
  if (!h.onDryRun) return;
  actions.push(
    act({
      key: `dry-run:${item.id}`,
      label: t("gdma.dryRun"),
      icon: <FlaskConical size={14} />,
      onClick: () => h.onDryRun?.(item)
    })
  );
};

/** A failed (not cancelled) card: the fixes its error asks for, each only where the view handles it. */
const pushErrorFixes = (actions: DownloadMenuAction[], item: DownloadItem, t: (key: string) => string, h: DownloadMenuHandlers) => {
  if (item.status !== "error") return;
  if (item.cookieRetry && item.profileId && h.onRetryWithCookies) {
    actions.push(
      act({
        key: `retry-cookies:${item.id}`,
        label: t("downloadCard.retryWithCookies"),
        icon: <Cookie size={14} />,
        onClick: () => h.onRetryWithCookies?.(item)
      })
    );
  }
  if (item.formatPick && h.onPickFormat) {
    actions.push(
      act({
        key: `pick-format:${item.id}`,
        label: t("downloadCard.pickFormat"),
        icon: <ListVideo size={14} />,
        onClick: () => h.onPickFormat?.(item)
      })
    );
  }
  if (item.ytdlpUpdate && h.onUpdateAndRetry) {
    actions.push(
      act({
        key: `update-retry:${item.id}`,
        label: t(h.updatingYtdlp ? "downloadCard.updating" : "downloadCard.updateAndRetry"),
        icon: <RefreshCcwDot size={14} />,
        disabled: !!h.updatingYtdlp,
        onClick: () => h.onUpdateAndRetry?.(item)
      })
    );
  }
  if (item.componentIssue && h.onInstallComponent) {
    actions.push(
      act({
        key: `install-component:${item.id}`,
        label: t("downloadCard.installComponent"),
        icon: <Wrench size={14} />,
        onClick: () => h.onInstallComponent?.()
      })
    );
  }
  pushDividerIfNeeded(actions, "fixes-div");
};

function getMenuPreset(item: DownloadItem): MenuPreset {
  // A cancelled job is finished like a failed one: restart or remove, never "cancel" again.
  if (item.status === "error" || item.status === "cancelled") return "error";
  if (item.status === "completed") return "completed";
  if (item.paused) return "paused";
  return "active";
}

/* -------------------------------------------------
 * Builders
 * ------------------------------------------------- */

function buildActiveMenu(item: DownloadItem, t: (key:string)=>string, h: DownloadMenuHandlers): DownloadMenuAction[] {
  const actions: DownloadMenuAction[] = [];

  actions.push(
    act({
      key: `pause:${item.id}`,
      label: t("gdma.pause"),
      icon: <Pause size={14} />,
      onClick: () => h.onTogglePause?.(item),
      disabled: !h.onTogglePause
    })
  );

  // No "play" here: an unfinished download has no playable file yet.
  pushDividerIfNeeded(actions, "pause-div");

  actions.push(
    act({
      key: `copy-url:${item.id}`,
      label: t("gdma.copyURL"),
      icon: <Copy size={14} />,
      onClick: () => h.onCopyUrl?.(item.url),
      disabled: !h.onCopyUrl
    }),
    act({
      key: `copy-command:${item.id}`,
      label: t("gdma.copyLine"),
      icon: <Terminal size={14} />,
      onClick: () => h.onCopyCommand?.(item),
      disabled: !h.onCopyCommand
    }),
    act({
      key: `navigate:${item.id}`,
      label: t("gdma.navigateToURL"),
      icon: <DownloadIcon size={14} />,
      onClick: () => h.onNavigate?.(item.url),
      disabled: !h.onNavigate
    })
  );

  if (h.onViewLog) {
    actions.push(
      act({
        key: `view-log:${item.id}`,
        label: t("gdma.viewLog"),
        icon: <FileText size={14} />,
        onClick: () => h.onViewLog?.(item)
      })
    );
  }

  pushDividerIfNeeded(actions, "danger-div");

  actions.push(
    act({
      key: `cancel:${item.id}`,
      label: t("gdma.cancel"),
      icon: <XCircle size={14} />,
      danger: true,
      onClick: () => h.onRemove?.(item.id),
      disabled: !h.onRemove
    })
  );

  return actions;
}

function buildPausedMenu(item: DownloadItem, t: (key:string)=>string, h: DownloadMenuHandlers): DownloadMenuAction[] {
  const actions: DownloadMenuAction[] = [];

  // Primary
  actions.push(
    act({
      key: `resume:${item.id}`,
      label: t("gdma.resume"),
      icon: <Play size={14} />,
      onClick: () => h.onTogglePause?.(item),
      disabled: !h.onTogglePause
    })
  );

  pushDividerIfNeeded(actions, "resume-div");

  actions.push(
    act({
      key: `copy-url:${item.id}`,
      label: t("gdma.copyURL"),
      icon: <Copy size={14} />,
      onClick: () => h.onCopyUrl?.(item.url),
      disabled: !h.onCopyUrl
    }),
    act({
      key: `copy-command:${item.id}`,
      label: t("gdma.copyLine"),
      icon: <Terminal size={14} />,
      onClick: () => h.onCopyCommand?.(item),
      disabled: !h.onCopyCommand
    }),
    act({
      key: `navigate:${item.id}`,
      label: t("gdma.navigateToURL"),
      icon: <MousePointerSquare size={14} />,
      onClick: () => h.onNavigate?.(item.url),
      disabled: !h.onNavigate
    })
  );

  if (h.onViewLog) {
    actions.push(
      act({
        key: `view-log:${item.id}`,
        label: t("gdma.viewLog"),
        icon: <FileText size={14} />,
        onClick: () => h.onViewLog?.(item)
      })
    );
  }

  // Danger
  pushDividerIfNeeded(actions, "d-danger");

  actions.push(
    act({
      key: `cancel:${item.id}`,
      label: t("gdma.cancel"),
      icon: <XCircle size={14} strokeWidth={2.5} />,
      danger: true,
      onClick: () => h.onRemove?.(item.id),
      disabled: !h.onRemove
    })
  );

  return actions;
}

function buildCompletedMenu(
  item: DownloadItem,
  t: (key:string)=>string,
  h: DownloadMenuHandlers
): DownloadMenuAction[] {
  const actions: DownloadMenuAction[] = [];

  // 1️⃣ Restart Download
  actions.push(
    act({
      key: `restart:${item.id}`,
      label: t("gdma.restart"),
      icon: <RefreshCw size={14} />,
      onClick: () => h.onRestart?.(item),
      disabled: !h.onRestart
    })
  );
  pushDryRun(actions, item, t, h);

  pushDividerIfNeeded(actions, "after-restart");

  // Skipped by the download archive, or a trial: there is no file of this run to play, show or delete.
  const archived = item.skipped === "archive" || item.skipped === "dryRun";

  // Opens the finished file with the system's default player.
  const isAudio = isAudioFormat(item.format);
  actions.push(
    act({
      key: `play:${item.id}`,
      label: t(isAudio ? "gdma.playMusic" : "gdma.playStream"),
      icon: isAudio ? <Play size={14} /> : <Tv size={14} />,
      onClick: () => h.onPlayStream?.(item),
      disabled: !h.onPlayStream || !item.localPath || archived
    })
  );

  actions.push(
    act({
      key: `open-location:${item.id}`,
      label: t("gdma.openDownloadLocation"),
      icon: <DownloadIcon size={14} />,
      onClick: () => h.onOpenLocation?.(item.localPath || item.outputDir || ""),
      disabled: !h.onOpenLocation || archived
    })
  );

  pushDividerIfNeeded(actions, "after-play");

  // 4️⃣ Open With (placeholder – sonra genişletilebilir)
  actions.push(
    act({
      key: `open-with:${item.id}`,
      label: t("gdma.openWith"),
      icon: <ExternalLink size={14} />,
      onClick: () => { }, // şimdilik boş
      disabled: true
    })
  );

  pushDividerIfNeeded(actions, "openwith-div");

  // 5️⃣ Copy URL
  actions.push(
    act({
      key: `copy-url:${item.id}`,
      label: t("gdma.copyURL"),
      icon: <Copy size={14} />,
      onClick: () => h.onCopyUrl?.(item.url),
      disabled: !h.onCopyUrl
    })
  );

  // 6️⃣ Copy Command Line
  actions.push(
    act({
      key: `copy-command:${item.id}`,
      label: t("gdma.copyLine"),
      icon: <Terminal size={14} />,
      onClick: () => h.onCopyCommand?.(item),
      disabled: !h.onCopyCommand
    })
  );

  // 7️⃣ Navigate To URL
  actions.push(
    act({
      key: `navigate:${item.id}`,
      label: t("gdma.navigateToURL"),
      icon: <LinkIcon size={14} />,
      onClick: () => h.onNavigate?.(item.url),
      disabled: !h.onNavigate
    })
  );

  // 8️⃣ View Log
  if (h.onViewLog) {
    actions.push(
      act({
        key: `view-log:${item.id}`,
        label: t("gdma.viewLog"),
        icon: <FileText size={14} />,
        onClick: () => h.onViewLog?.(item)
      })
    );
  }

  pushDividerIfNeeded(actions, "c-danger-div");

  // 9️⃣ Remove From Queue
  actions.push(
    act({
      key: `remove:${item.id}`,
      label: t("gdma.removeFromQueue"),
      icon: <MinusCircle size={14} />,
      onClick: () => h.onRemove?.(item.id),
      disabled: !h.onRemove
    })
  );

  pushDividerIfNeeded(actions, "removequeue-div");


  // 🔴 Delete Downloaded File
  actions.push(
    act({
      key: `delete-file:${item.id}`,
      label: t("gdma.deleteFile"),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: () => h.onDeleteFile?.(item),
      disabled: archived
    })
  );

  return actions;
}


function buildErrorMenu(item: DownloadItem, t: (key:string)=>string, h: DownloadMenuHandlers): DownloadMenuAction[] {
  const actions: DownloadMenuAction[] = [];
  pushErrorFixes(actions, item, t, h);

  actions.push(
    act({
      key: `restart:${item.id}`,
      label: t("gdma.restart"),
      icon: <RefreshCw size={14} />,
      onClick: () => h.onRestart?.(item),
      disabled: !h.onRestart
    })
  );
  pushDryRun(actions, item, t, h);

  if (h.onViewLog) {
    actions.push(
      act({
        key: `view-log:${item.id}`,
        label: t("gdma.viewLog"),
        icon: <FileText size={14} />,
        onClick: () => h.onViewLog?.(item)
      })
    );
  }

  pushDividerIfNeeded(actions, "viewlog-div");

  actions.push(
    act({
      key: `copy-url:${item.id}`,
      label: t("gdma.copyURL"),
      icon: <Copy size={14} />,
      onClick: () => h.onCopyUrl?.(item.url),
      disabled: !h.onCopyUrl
    })
  );

  pushDividerIfNeeded(actions, "ddanger-div");

  actions.push(
    act({
      key: `remove:${item.id}`,
      label: t("gdma.removeFromQueue"),
      icon: <MinusCircle size={14} />,
      danger: true,
      onClick: () => h.onRemove?.(item.id),
      disabled: !h.onRemove
    })
  );

  return actions;
}

/* -------------------------------------------------
 * Public API
 * ------------------------------------------------- */

export function getDownloadMenuActions(
  item: DownloadItem,
  t: (key: string ) => string,
  handlers: DownloadMenuHandlers = {}
): DownloadMenuAction[] {
  const actions = buildMenu(item, t, handlers);
  const follow = handlers.onFollowChannel;
  if (follow && channelUrl(item.url)) {
    // Right after "Open URL in browser", as in the card-menu sketch.
    const at = actions.findIndex(a => a.type === "item" && a.key.startsWith("navigate:"));
    actions.splice(at < 0 ? actions.length : at + 1, 0, {
      type: "item",
      key: `follow-channel:${item.id}`,
      label: t("follow.followChannel"),
      icon: <Wifi size={14} />,
      onClick: () => follow(item.url)
    });
  }
  return actions;
}

function buildMenu(item: DownloadItem, t: (key: string) => string, handlers: DownloadMenuHandlers): DownloadMenuAction[] {
  switch (getMenuPreset(item)) {
    case "active":
      return buildActiveMenu(item, t, handlers);
    case "paused":
      return buildPausedMenu(item, t, handlers);
    case "completed":
      return buildCompletedMenu(item, t, handlers);
    case "error":
      return buildErrorMenu(item, t, handlers);
    default:
      return [];
  }
}
