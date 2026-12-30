import type { AppState } from "../../state/appState";
import type { DownloadFormat, DownloadItem } from "../../types";
import { EmptyHero } from "./EmptyHero";
import { OpeningStage } from "../decor/opening/OpeningStage";
import { GridDownloads } from "./GridDownloads";
import { ListDownloads } from "./ListDownloads";
import { TerminalView } from "./TerminalView";
import { FollowView } from "../follow/FollowView";

interface AppContentProps {
  viewMode: AppState["viewMode"];
  heroEmpty: boolean;
  displayItems: DownloadItem[];
  terminalSelectedId: string | null;
  format: DownloadFormat;
  quality: string;
  outputDir: string;
  logs: Record<string, string[]>;
  version: string;
  t: (key: string) => string;
  notify: (message: string, type?: "success" | "error" | "warning") => void;
  onSelectTerminalId: (id: string) => void;
  onCancel: (id: string) => void;
  onRestart: (item: DownloadItem) => Promise<void>;
  onRetryWithCookies?: React.ComponentProps<typeof GridDownloads>["onRetryWithCookies"];
  onPickFormat?: React.ComponentProps<typeof GridDownloads>["onPickFormat"];
  onUpdateAndRetry?: React.ComponentProps<typeof GridDownloads>["onUpdateAndRetry"];
  onTogglePause: (item: DownloadItem) => Promise<void>;
  onViewLog: (item: { id?: string | null }) => void;
  onCopyCommand: (item: DownloadItem) => Promise<void>;
  /** "Try without downloading": given only at Expert level. */
  onDryRun?: (item: DownloadItem) => void;
  onOpenLocation: (dir?: string | null) => Promise<void>;
  onDeleteFile: (item: DownloadItem) => Promise<void>;
  onPlay: (item: DownloadItem) => Promise<void>;
}

export function AppContent({
  viewMode,
  heroEmpty,
  displayItems,
  terminalSelectedId,
  format,
  quality,
  outputDir,
  logs,
  version,
  t,
  notify,
  onSelectTerminalId,
  onCancel,
  onRestart,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry,
  onTogglePause,
  onViewLog,
  onCopyCommand,
  onDryRun,
  onOpenLocation,
  onDeleteFile,
  onPlay
}: AppContentProps) {
  return (
    <main
      className={`relative flex-1 flex flex-col min-h-0 overflow-y-auto ${viewMode === "list"
        ? ""
        : ""
        } ${viewMode !== "cloud" && viewMode !== "terminal" && heroEmpty ? "justify-center" : ""}`}
    >
      {viewMode === "cloud" ? (
        <FollowView />
      ) : viewMode === "terminal" ? (
        <TerminalView
          items={displayItems}
          selectedId={terminalSelectedId}
          onSelect={onSelectTerminalId}
          format={format}
          quality={quality}
          outputDir={outputDir}
          logs={logs}
          onCancel={onCancel}
          onRestart={onRestart}
          onTogglePause={onTogglePause}
          onCopyUrl={url => navigator.clipboard.writeText(url).catch(() => notify(t("notification.messages.copyFailed"), "error"))}
          onNavigate={url => window.open(url, "_blank")}
          onCopyCommand={onCopyCommand}
          onDryRun={onDryRun}
          onOpenLocation={onOpenLocation}
          onDeleteFile={onDeleteFile}
          onPlayStream={onPlay}
          onRetryWithCookies={onRetryWithCookies}
          onPickFormat={onPickFormat}
          onUpdateAndRetry={onUpdateAndRetry}
          onMenuUnavailable={() => notify(t("notification.messages.terminal.menu"), "warning")}
        />
      ) : heroEmpty ? (
        <>
          <EmptyHero version={version} />
          <OpeningStage />
        </>
      ) : viewMode === "list" ? (
        <ListDownloads
          items={displayItems}
          onCancel={onCancel}
          onRestart={onRestart}
          onTogglePause={onTogglePause}
          onViewLog={onViewLog}
          onCopyCommand={onCopyCommand}
          onDryRun={onDryRun}
          onOpenLocation={onOpenLocation}
          onDeleteFile={onDeleteFile}
          onPlay={onPlay}
          onRetryWithCookies={onRetryWithCookies}
          onPickFormat={onPickFormat}
          onUpdateAndRetry={onUpdateAndRetry}
        />
      ) : (
        <GridDownloads
          items={displayItems}
          onCancel={onCancel}
          onRestart={onRestart}
          onRetryWithCookies={onRetryWithCookies}
          onPickFormat={onPickFormat}
          onUpdateAndRetry={onUpdateAndRetry}
          onTogglePause={onTogglePause}
          onViewLog={onViewLog}
          onCopyCommand={onCopyCommand}
          onDryRun={onDryRun}
          onOpenLocation={onOpenLocation}
          onDeleteFile={onDeleteFile}
          onPlay={onPlay}
        />
      )}
    </main>
  );
}

