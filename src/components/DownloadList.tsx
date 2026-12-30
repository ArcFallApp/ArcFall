import { useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Menu, Music2, Play, Search } from "lucide-react";
import { DownloadItem } from "../types";
import { MenuItem } from "./MenuItem";
import { getDownloadMenuActions } from "../lib/downloadMenu/getDownloadMenuActions";
import { useFollow } from "../features/follow/followStore";
import { Popover } from "./ui/Popover";
import { useI18n } from "../hooks/useI18n";
import { completedStatusKey, errorReason } from "../utils/downloadStatus";
import { ThumbError } from "./ThumbError";
import { useErrorFixes, type ErrorFixProps } from "./app/useErrorFixes";
import { TrialTag } from "./DownloadCard";
import { normalizeText } from "../lib/normalizeText";
import { isSafeThumbUrl } from "../utils/url";
import { isAudioFormat } from "../lib/downloadFormat";
import { ArcFallLoader } from "./brand/ArcFallLoader";
import { useStartScheduleStore } from "../features/startSchedule/useStartScheduleStore";
import { holdOf, holdText } from "../features/startSchedule/scheduleModel";
import type { Language } from "../i18n/translations";

interface Props extends ErrorFixProps {
  items: DownloadItem[];
  onCancel: (id: string) => void;
  onRestart?: (item: DownloadItem) => void;
  onCopyUrl?: (url: string) => void;
  onNavigate?: (url: string) => void;
  onTogglePause?: (item: DownloadItem) => void;
  onViewLog?: (item: DownloadItem) => void;
  onOpenLocation?: (path: string) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onDryRun?: (item: DownloadItem) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  onPlayStream?: (item: DownloadItem) => void;
}

export function DownloadList({
  items,
  onCancel,
  onRestart,
  onCopyUrl,
  onNavigate,
  onTogglePause,
  onViewLog,
  onOpenLocation,
  onCopyCommand,
  onDryRun,
  onDeleteFile,
  onPlayStream,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry
}: Props) {
  const { t, lang } = useI18n();
  const fixes = useErrorFixes({ onRetryWithCookies, onPickFormat, onUpdateAndRetry });
  const [filterText, setFilterText] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const menuButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const filteredItems = useMemo(() => {
    const normalize = (text: string) =>
      normalizeText(text, lang === "turkish" ? "tr" : "en");
    const needle = normalize(filterText.trim());
    if (!needle) return items;
    return items.filter(item => {
      const title = normalize(item.title || "");
      const url = normalize(item.url || "");
      return title.includes(needle) || url.includes(needle);
    });
  }, [items, filterText, lang]);

  return (
    <div className="w-full pb-0">
      {/* HEADER */}
      <div className="grid grid-cols-[150px_1fr_220px_80px_120px_80px_80px_50px] text-[13px] font-semibold tracking-wide text-gray-200 border-b border-[var(--line)] px-5 h-12">
        <div className="flex items-center"> {t("listView.thumbnail")} </div>
        <div className="flex items-center gap-2 text-[13px] font-medium">
          <Search size={14} className="text-gray-300" />
          <input
            value={filterText}
            onChange={e => setFilterText(e.target.value)}
            placeholder={t("listView.title")}
            className="bg-transparent outline-none text-gray-100 placeholder:text-gray-400 text-[13px] w-full"
          />
        </div>
        <div className="flex justify-center items-center">{t("listView.progress")}</div>
        <div className="flex justify-center items-center">{t("listView.total")}</div>
        <div className="flex justify-center items-center">{t("listView.speed")}</div>
        <div className="flex justify-center items-center">{t("listView.eta")}</div>
        <div className="flex justify-center items-center">{t("listView.elapsed")}</div>
      </div>

      {/* ROWS */}
      <div className="divide-y divide-[var(--line-soft)]">
        <AnimatePresence initial={false}>
          {filteredItems.map(item => {
            const actions = getDownloadMenuActions(item, t, {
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
              onFollowChannel: (url: string) => useFollow.getState().openAdd(url),
              ...fixes.handlersFor(() => menuButtonRefs.current[item.id] ?? null)
            });

            return (
              <motion.div
                key={item.id}
                layout
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="grid grid-cols-[150px_1fr_220px_80px_120px_80px_80px_50px] items-center text-sm text-gray-200 px-5 py-3 hover:bg-[var(--bg-field)]"
              >
                {/* THUMB */}
                <div className="flex items-center">
                  <div className="relative h-16 w-24 rounded-md bg-[var(--bg-field)] overflow-hidden border border-[var(--line)] flex items-center justify-center">
                    {item.status === "metadata" ? (
                      <ArcFallLoader size={22} label={t("gridView.status.fetchingInfo")} />
                    ) : item.thumb && isSafeThumbUrl(item.thumb) ? (
                      <img
                        src={item.thumb}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="text-[var(--accent)]">
                        {isAudioFormat(item.format) ? (
                          <Music2 size={22} />
                        ) : (
                          <Play size={22} />
                        )}
                      </div>
                    )}
                    {item.status === "error" && <ThumbError reason={errorReason(item, t)} hint={t("listView.errorHint")} />}
                  </div>
                </div>

                {/* TITLE */}
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="text-[13px] font-bold text-white truncate">
                    {item.dryRun && <TrialTag label={t("gridView.tag.trial")} />}
                    {item.title}
                  </div>
                </div>

                {/* PROGRESS */}
                <div className="flex items-center gap-2 w-full">
                  <ProgressCell item={item} />
                </div>

                <div className="text-center text-[13px] text-gray-300">
                  {item.totalSize || "~"}
                </div>
                <div className="text-center text-[13px] text-gray-300">
                  {item.speed || "~"}
                </div>
                <div className="text-center text-[13px] text-gray-300">
                  {/* yt-dlp's last time left (NA, 0:00) means nothing once the download ended. */}
                  {["completed", "error", "cancelled"].includes(item.status) ? "~" : item.eta || "~"}
                </div>
                <div className="text-center text-[13px] text-gray-300">
                  {item.elapsed || "~"}
                </div>

                {/* MENU */}
                <div className="flex justify-end">
                  <button
                    ref={el => (menuButtonRefs.current[item.id] = el)}
                    onClick={e => {
                      e.stopPropagation();
                      setOpenId(prev => (prev === item.id ? null : item.id));
                    }}
                    className="h-9 w-9 rounded-md text-[var(--accent)] hover:bg-black/15 flex items-center justify-center"
                    aria-label="More"
                  >
                    <Menu size={20} />
                  </button>

                  <Popover
                    open={openId === item.id}
                    anchorRef={{
                      current: menuButtonRefs.current[item.id]
                    }}
                    onClose={() => setOpenId(null)}
                    placement="top-center"
                    offset={6}
                    withArrow
                    topBoundary={50}
                  >
                    <div className="w-52 overflow-hidden p-2">
                      {actions.map(action => (
                        action.type === "divider" ? (
                          <div key={action.key} className="my-1 h-px bg-white/10" />
                        ) :
                          <MenuItem
                            key={action.key}
                            icon={action.icon}
                            label={action.label}
                            danger={action.danger}
                            // disabled={action.disabled}
                            className={
                              action.disabled
                                ? "opacity-50 cursor-not-allowed hover:bg-transparent"
                                : "hover hover:bg-white/5"
                            }
                            onClick={() => {
                              if (action.disabled) return;
                              action.onClick();
                              setOpenId(null);
                            }}
                          />
                      ))}
                    </div>
                  </Popover>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      {fixes.picker}
    </div>
  );
}

/* ---------------- PROGRESS CELL ---------------- */

function ProgressCell({ item }: { item: DownloadItem }) {
  const { t, lang } = useI18n();
  const [hovering, setHovering] = useState(false);
  const gate = useStartScheduleStore(s => s.gate);
  // Held back by the start schedule: the card's words and its "Start now".
  const hold = holdOf(item, gate);
  const percent = Math.min(item.percent || 0, 100);
  const statusText = hold
    ? holdText(hold, Date.now(), lang as Language, t)
    : item.status === "completed"
      ? t(completedStatusKey(item))
      : item.status === "cancelled"
        ? t("gridView.status.cancelled")
      : item.status === "error"
        ? t("gridView.status.failed")
        : item.status === "metadata"
          ? t("gridView.status.fetchingInfo")
        : item.paused
          ? t("listView.paused")
          : `${Math.floor(percent)}%`;

  return (
    <div className="flex items-center w-full">
      <div
        className="relative flex-1 min-w-0"
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        <div className="relative h-2.5 bg-[var(--line-soft)] rounded-full overflow-hidden border border-[var(--line)]">
          <div
            className="h-full rounded-full"
            style={{
              width: `${percent}%`,
              background:
                item.status === "error" || item.status === "cancelled"
                  ? "var(--state-err)"
                  : hold
                    ? "var(--state-info)"
                  : item.paused
                    ? "var(--state-pause)"
                  : "var(--grad-progress)"
            }}
          />
          <div className="absolute inset-0 flex items-center justify-center text-[7px] font-semibold text-white drop-shadow-sm">
            {statusText}
          </div>
        </div>
        <AnimatePresence>
          {hovering && (
            <motion.div
              initial={{ opacity: 0, y: 4, scale: 0.98 }}
              animate={{ opacity: 1, y: -2, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.12, ease: "easeOut" }}
              className="pointer-events-none absolute inset-x-0 -top-6 flex justify-center z-20"
            >
              <div className="relative text-xs text-[var(--text-inverse)] bg-white px-3 py-1 rounded shadow-md">
                <div className="font-semibold">{statusText}</div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {hold && (
        <button
          onClick={() => void useStartScheduleStore.getState().startNow(item.id)}
          className="ml-2 shrink-0 whitespace-nowrap rounded-lg border border-[var(--accent)] px-3 py-1 text-xs text-[var(--accent)] hover:bg-white/5"
        >
          {t("schedule.startNow")}
        </button>
      )}
    </div>
  );
}
