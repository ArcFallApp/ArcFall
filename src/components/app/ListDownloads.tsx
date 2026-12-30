import { DownloadList } from "../DownloadList";
import { DownloadItem } from "../../types";
import type { ErrorFixProps } from "./useErrorFixes";

interface Props extends ErrorFixProps {
  items: DownloadItem[];
  onCancel: (id: string) => void;
  onRestart: (item: DownloadItem) => void;
  onTogglePause: (item: DownloadItem) => void;
  onViewLog?: (item: DownloadItem) => void;
  onOpenLocation?: (path: string) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onDryRun?: (item: DownloadItem) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  onPlay?: (item: DownloadItem) => void;
}

export function ListDownloads({
  items,
  onCancel,
  onRestart,
  onTogglePause,
  onViewLog,
  onOpenLocation,
  onCopyCommand,
  onDryRun,
  onDeleteFile,
  onPlay,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry
}: Props) {
  return (
    <div className="w-full pb-12">
      <DownloadList
        items={items}
        onCancel={onCancel}
        onRestart={onRestart}
        onTogglePause={onTogglePause}
        onViewLog={onViewLog}
        onOpenLocation={onOpenLocation}
        onCopyCommand={onCopyCommand}
        onDryRun={onDryRun}
        onDeleteFile={onDeleteFile}
        onPlayStream={onPlay}
        onRetryWithCookies={onRetryWithCookies}
        onPickFormat={onPickFormat}
        onUpdateAndRetry={onUpdateAndRetry}
        onCopyUrl={url => navigator.clipboard.writeText(url).catch(() => {})}
        onNavigate={url => window.open(url, "_blank")}
      />
    </div>
  );
}
