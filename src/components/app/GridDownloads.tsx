import { AnimatePresence } from "framer-motion";
import { DownloadCard } from "../DownloadCard";
import { DownloadItem } from "../../types";
import { useDayDecor } from "../../features/decor/useDayDecor";

interface Props {
  items: DownloadItem[];
  onCancel: (id: string) => void;
  onRestart: (item: DownloadItem) => void;
  onRetryWithCookies?: React.ComponentProps<typeof DownloadCard>["onRetryWithCookies"];
  onPickFormat?: React.ComponentProps<typeof DownloadCard>["onPickFormat"];
  onUpdateAndRetry?: React.ComponentProps<typeof DownloadCard>["onUpdateAndRetry"];
  onTogglePause: (item: DownloadItem) => void;
  onViewLog?: (item: DownloadItem) => void;
  onOpenLocation?: (path: string) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onDryRun?: (item: DownloadItem) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  onPlay?: (item: DownloadItem) => void;
}

export function GridDownloads({
  items,
  onCancel,
  onRestart,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry,
  onTogglePause,
  onViewLog,
  onOpenLocation,
  onCopyCommand,
  onDryRun,
  onDeleteFile,
  onPlay
}: Props) {
  // Once for the grid, not one clock and listener set per card.
  const decor = useDayDecor();
  return (
    <div className="w-full flex justify-center pt-5 pb-12">
      <div className="flex w-full max-w-6xl flex-wrap justify-center gap-6">
        <AnimatePresence initial={false}>
          {items.map(item => (
            <DownloadCard
              key={item.id}
              item={item}
              decor={decor}
              onCancel={onCancel}
              onRestart={onRestart}
              onRetryWithCookies={onRetryWithCookies}
              onPickFormat={onPickFormat}
              onUpdateAndRetry={onUpdateAndRetry}
              onTogglePause={onTogglePause}
              onViewLog={onViewLog}
              onOpenLocation={onOpenLocation}
              onCopyCommand={onCopyCommand}
              onDryRun={onDryRun}
              onDeleteFile={onDeleteFile}
              onPlayStream={onPlay}
              onCopyUrl={url => navigator.clipboard.writeText(url).catch(() => {})}
              onNavigate={url => window.open(url, "_blank")}
            />
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
