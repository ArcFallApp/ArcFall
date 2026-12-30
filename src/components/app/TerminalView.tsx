import { useEffect, useMemo, useRef, useState } from "react";
import { DownloadItem } from "../../types";
import { Copy, Search, FileCode, ArrowDown, PencilLine, Menu, CheckCheckIcon, Music2, Play } from "lucide-react";
import { Tooltip } from "../Tooltip";
import { IconBar, IconConfig } from "../IconBar";
import { SearchPanel } from "../ui/SearchPanel";
import { DropdownMenu } from "../ui/DropdownMenu";
import { useI18n } from "../../hooks/useI18n";
import { normalizeText } from "../../lib/normalizeText";
import { isSafeThumbUrl } from "../../utils/url";

import { getDownloadMenuActions } from "../../lib/downloadMenu/getDownloadMenuActions";
import { useFollow } from "../../features/follow/followStore";

import { Popover } from "../ui/Popover";
import { MenuItem } from "../MenuItem";
import { ArcFallLoader } from "../brand/ArcFallLoader";
import { isAudioFormat } from "../../lib/downloadFormat";
import { ThumbError } from "../ThumbError";
import { errorReason } from "../../utils/downloadStatus";
import { useErrorFixes, type ErrorFixProps } from "./useErrorFixes";
import { useSeedLogs } from "../../hooks/useSeedLogs";

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function highlightMatches(text: string, query: string) {
  if (!query.trim()) return text;

  const regex = new RegExp(`(${escapeRegex(query)})`, "gi");

  return text.split(regex).map((chunk, i) => {
    if (chunk.toLowerCase() === query.toLowerCase()) {
      return (
        <span key={i} className="bg-warn/30 text-[var(--warn-soft)] font-semibold px-0.5 rounded">
          {chunk}
        </span>
      );
    }
    return chunk;
  });
}

function makeIcon(config: IconConfig): IconConfig {
  return config;
}

interface Props extends ErrorFixProps {
  items: DownloadItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  format: string;
  quality: string;
  outputDir: string;
  logs: Record<string, string[]>;
  onCancel?: (id: string) => void;
  onRestart?: (item: DownloadItem) => void;
  onCopyUrl?: (url: string) => void;
  onNavigate?: (url: string) => void;
  onTogglePause?: (item: DownloadItem) => void;
  onMenuUnavailable?: () => void;
  onOpenLocation?: (path: string) => void;
  onCopyCommand?: (item: DownloadItem) => void;
  onDryRun?: (item: DownloadItem) => void;
  onDeleteFile?: (item: DownloadItem) => void;
  onPlayStream?: (item: DownloadItem) => void;
}

export function TerminalView({
  items,
  selectedId,
  onSelect,
  format,
  quality,
  outputDir,
  logs,
  onCancel,
  onRestart,
  onCopyUrl,
  onNavigate,
  onTogglePause,
  onMenuUnavailable,
  onOpenLocation,
  onCopyCommand,
  onDryRun,
  onDeleteFile,
  onPlayStream,
  onRetryWithCookies,
  onPickFormat,
  onUpdateAndRetry
}: Props) {
  // translate
  const { t, lang } = useI18n();
  const fixes = useErrorFixes({ onRetryWithCookies, onPickFormat, onUpdateAndRetry });
  const hasDownloads = items.length > 0;

  const [copied, setCopied] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  /* Tooltip State */
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  /* Search */
  const [query, setQuery] = useState("");
  const normalizedQuery = normalizeText(query.trim(), lang === "turkish" ? "tr" : "en");

  /* Log Mode */
  const [logMode, setLogMode] = useState<"raw" | "arcfall">("raw");
  const [logDropdownOpen, setLogDropdownOpen] = useState(false);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const logButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  /* Filtered Items */
  const filteredItems = useMemo(() => {
    if (!normalizedQuery) return items;

    return items.filter(it => {
      const title = normalizeText(it.title || "", lang === "turkish" ? "tr" : "en");
      const url = normalizeText(it.url || "", lang === "turkish" ? "tr" : "en");
      return title.includes(normalizedQuery) || url.includes(normalizedQuery);
    });
  }, [items, normalizedQuery, lang]);

  /* Selected Item */
  const selected =
    useMemo(() => filteredItems.find(it => it.id === selectedId) ?? filteredItems[0] ?? undefined, [filteredItems, selectedId]);

  /* Logs */
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showScroll, setShowScroll] = useState(false);
  const hideTimer = useRef<number | null>(null);

  const selectedLogs = logs[selected?.id || ""] ?? [];
  // A card restored after a reload has no log on this page yet: Rust still has it.
  useSeedLogs(selected?.id, selected ? selected.id in logs : true);

  useEffect(() => {
    if (!autoScroll) return;

    const el = scrollRef.current;
    if (!el) return;

    el.scrollTop = el.scrollHeight;
  }, [selectedLogs.length, selected?.id, autoScroll]);


  const lines =
    logMode === "arcfall"
      ? buildLogArray(selected, format, quality, outputDir, [], true, t)
      : buildLogArray(selected, format, quality, outputDir, selectedLogs, false, t);

  /* Copy Logs */
  const copyLogs = () => {
    const fullLog = lines.join("\n");
    navigator.clipboard.writeText(fullLog).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  /* Search Log */
  const [searchPanelOpen, setSearchPanelOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const closeActionMenu = () => {
    setActionMenuOpen(false);
  };

  const closeSearchPanel = () => {
    if (!searchPanelOpen) return;
    setSearchPanelOpen(false);
    setSearchQuery("");
  };

  /* Scroll Visibility */
  const handleMouseEnterLog = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setShowScroll(true);
  };

  const handleMouseLeaveLog = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);

    hideTimer.current = window.setTimeout(() => {
      setShowScroll(false);
      hideTimer.current = null;
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  const ICON_ACTIONS: IconConfig[] = [
    makeIcon({
      id: "logMode",
      icon: <FileCode size={20} />,
      tooltip: t("terminal.tooltip.logOptions"),
      externalRef: logButtonRef,
      onClick: () => {
        closeSearchPanel();
        setLogDropdownOpen(prev => !prev);
      },
      placement: "top",
      showArrow: false,
      bounce: true,
      divider: true,
      tooltipOffset: 30
    }),
    makeIcon({
      id: "autoscroll",
      icon: autoScroll
        ? <ArrowDown size={20} />
        : <ArrowDown size={20} className="text-gray-500" />,
      tooltip: autoScroll ? t("terminal.tooltip.autoscroll.disable") : t("terminal.tooltip.autoscroll.enable"),
      onClick: () => setAutoScroll(prev => !prev),
      placement: "top",
      bounce: true,
      showArrow: false,
      tooltipOffset: 30
    }),
    makeIcon({
      id: "search",
      icon: <Search size={20} />,
      tooltip: t("terminal.tooltip.search"),
      externalRef: searchButtonRef,
      onClick: () => {
        closeActionMenu();
        if (!searchButtonRef.current) return;
        requestAnimationFrame(() => setSearchPanelOpen(prev => !prev));
      },
      placement: "top",
      showArrow: false,
      bounce: true,
      tooltipOffset: 30
    }),

    makeIcon({
      id: "copy",
      icon: copied ? <CheckCheckIcon size={20} /> : <Copy size={20} />,
      tooltip: copied ? t("terminal.tooltip.copyLog.copied") : t("terminal.tooltip.copyLog.copy"),
      onClick: () => {
        closeActionMenu();
        closeSearchPanel();
        copyLogs();
      },
      placement: "top",
      showArrow: false,
      maxWidth: 200,
      bounce: true,
      tooltipOffset: 30,
      divider: true
    }),
    makeIcon({
      id: "menu",
      icon: <Menu size={20} />,
      tooltip: actionMenuOpen ? t("terminal.tooltip.menu.close") : t("terminal.tooltip.menu.open"),
      externalRef: menuButtonRef,
      onClick: () => {
        if (!selected) {
          onMenuUnavailable?.();
          return;
        }
        closeSearchPanel();
        setActionMenuOpen(prev => !prev);
      },
      placement: "top",
      showArrow: false,
      maxWidth: 200,
      bounce: true,
      tooltipOffset: 30,
      divider: true
    })
  ];

  const handleIconClick = (id: string) => {
    if (id !== "search" && searchPanelOpen) closeSearchPanel();
    if (id !== "logMode" && logDropdownOpen) setLogDropdownOpen(false);
    if (id !== "menu" && actionMenuOpen) setActionMenuOpen(false);
  };

  useEffect(() => {
    const warn = () => {
      // surface a warning toast via window event; keep silent if handlers missing
      const event = new CustomEvent("notify", { detail: { type: "error", message: t("terminal.notify.error") } });
      window.dispatchEvent(event);
    };
    window.addEventListener("terminal-menu-warning", warn);
    return () => window.removeEventListener("terminal-menu-warning", warn);
  }, []);

  return (
    <div className="flex flex-1 w-full min-h-0 overflow-hidden bg-[var(--bg-deep)]">

      {/* Sidebar */}
      <aside className="w-60 border-r border-[var(--line)] bg-[var(--bg-deep)] flex flex-col min-h-0">

        {/* Search Bar */}
        <div className="h-[2.7rem] w-full px-3 flex items-center">
          <div className="flex items-center gap-2 w-full">
            <Search size={15} className="text-gray-400 shrink-0" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t("terminal.sidebar.search.placeholder")}
              className="bg-transparent outline-none flex-1 text-gray-200 placeholder:text-gray-500 text-[11px] font-semibold leading-none"
            />
          </div>
        </div>

        {/* Download List */}
        <div className="flex-1 overflow-y-auto -mt-3">
          {filteredItems.map(item => {
            const active = item.id === selected?.id;
            const percent = Math.min(item.percent || 0, 100);

            return (
              <button
                key={item.id}
                ref={(el) => (itemRefs.current[item.id] = el)}
                onMouseEnter={() => setHoveredId(item.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => onSelect(item.id)}
                className={`relative w-full px-3 py-2 text-left ${active ? "text-gray-200" : "text-gray-200 hover:bg-[var(--bg-field)]"
                  }`}
              >
                {active && (
                  <div
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] rounded-r-md sidebar-flow"
                    style={{ height: "80%" }}
                  />
                )}

                <div className="flex items-center gap-3 h-[3rem]">
                  <div className="relative w-16 h-10 shrink-0 rounded-sm overflow-hidden">
                  {item.thumb && isSafeThumbUrl(item.thumb) ? (
                    <img
                      src={item.thumb}
                      alt=""
                      className="w-16 h-10 object-cover rounded-sm border border-[var(--line)]"
                    />
                  ) : (
                    <div className="w-16 h-10 rounded-sm border border-[var(--line)] bg-[var(--bg-deep)] text-[var(--accent)] flex items-center justify-center">
                      {item.status === "metadata" ? (
                        <ArcFallLoader size={18} label={t("gridView.status.fetchingInfo")} />
                      ) : isAudioFormat(item.format) ? (
                        <Music2 size={16} />
                      ) : (
                        <Play size={16} />
                      )}
                    </div>
                  )}
                  {/* The row's own hover text names the reason (below the title). */}
                  {item.status === "error" && <ThumbError reason={errorReason(item, t)} iconSize={16} tooltip={false} />}
                  </div>

                  <div className="flex flex-col flex-1 min-w-0">
                    <div
                      className={`${active ? "text-[var(--accent)]" : "text-white"
                        } text-[12px] font-semibold truncate`}
                    >
                      {item.title}
                    </div>

                    <div className="h-1.5 bg-[var(--bg-card)] mt-2 rounded-full overflow-hidden">
                      <div
                        className="h-full"
                        style={{
                          width: `${percent}%`,
                          background:
                            item.status === "error" || item.status === "cancelled"
                              ? "var(--state-err)"
                              : item.paused
                                ? "var(--state-pause)"
                                : "var(--grad-progress)"
                        }}
                      />
                    </div>
                  </div>
                </div>
              </button>
            );
          })}

          {/* SINGLE Tooltip (Correct!) */}
          {hoveredId && itemRefs.current[hoveredId] && (
            <Tooltip
              anchorRef={{ current: itemRefs.current[hoveredId] }}
              open={true}
              placement="bottom"
              offset={2}
              maxWidth={450}
              animate={true}
              fontWeight="bold"
              fontSize="12px"
            >
              {(() => {
                const hovered = filteredItems.find(x => x.id === hoveredId);
                if (!hovered) return null;
                return (
                  <>
                    {hovered.title}
                    {hovered.status === "error" && (
                      <>
                        <div className="mt-1 font-normal text-[var(--state-err)]">{errorReason(hovered, t)}</div>
                        <div className="mt-1 font-normal opacity-70">{t("terminal.errorHint")}</div>
                      </>
                    )}
                  </>
                );
              })()}
            </Tooltip>
          )}
        </div>
      </aside>

      {/* Terminal Panel */}
      <section className="flex-1 flex flex-col overflow-hidden bg-[var(--bg-deep)] relative">

        {/* Title Row */}
        <div className="px-5 pt-3 pb-2 h-[2.7rem] flex justify-between items-center relative">
          <SearchPanel
            open={searchPanelOpen}
            anchorRef={searchButtonRef}
            onClose={closeSearchPanel}
            title={t("terminal.search.title")}
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={t("terminal.search.placeholder")}
            endIcon={<PencilLine size={18} />}
            endIconClassName="text-[var(--accent-bright)]"
            accentClassName="border-[rgb(var(--accent-bright-rgb)/0.5)]"
            placement="bottom-start"
            offset={5}
            gap={-2}
          />

          <div className="text-[12px] font-semibold text-gray-200 truncate select-none">
            {selected?.title}
          </div>

          <div className="flex items-center gap-2">
            <IconBar icons={ICON_ACTIONS} onAnyClick={handleIconClick} disabled={!hasDownloads} />
          </div>

        </div>

        <DropdownMenu
          open={logDropdownOpen}
          onClose={() => setLogDropdownOpen(false)}
          anchorRef={logButtonRef}
          width={180}
          placement="bottom-start"
          offset={2}
          gap={-2}
          items={[
            {
              key: "raw",
              label: t("terminal.tooltip.logMode.terminal"),
              onSelect: () => setLogMode("raw"),
              active: logMode === "raw"
            },
            {
              key: "arcfall",
              label: t("terminal.tooltip.logMode.arcfall"),
              onSelect: () => setLogMode("arcfall"),
              active: logMode === "arcfall"
            }
          ]}
        />

        {selected && (
          <Popover
            open={actionMenuOpen}
            anchorRef={menuButtonRef}
            onClose={closeActionMenu}
            placement="bottom-start"
            offset={4}
            topBoundary={50}
          >
            <div className="w-52 p-2">
              {getDownloadMenuActions(
                selected,
                t,
                {
                  onTogglePause,
                  onRestart,
                  onCopyUrl,
                  onNavigate,
                  onRemove: onCancel,
                  onOpenLocation,
                  onCopyCommand,
                  onDryRun,
                  onDeleteFile,
                  onPlayStream,
                  onFollowChannel: (url: string) => useFollow.getState().openAdd(url),
                  ...fixes.handlersFor(() => menuButtonRef.current)
                }
              ).map(action =>
                action.type === "divider" ? (
                  <div key={action.key} className="my-1 h-px bg-white/10" />
                ) : (
                  <MenuItem
                    key={action.key}
                    icon={action.icon}
                    label={action.label}
                    danger={action.danger}
                    className={
                      action.disabled
                        ? "opacity-50 cursor-not-allowed hover:bg-transparent"
                        : "hover:bg-white/5"
                    }
                    onClick={() => {
                      if (action.disabled) return;
                      action.onClick();
                      closeActionMenu();
                    }}
                  />
                )
              )}
            </div>
          </Popover>
        )}


        {fixes.picker}

        <div className="px-3 pb-0.5">
          <div className="h-px w-full bg-[var(--text-icon)]" />
        </div>

        {/* Logs */}
        <div
          ref={scrollRef}
          onMouseEnter={handleMouseEnterLog}
          onMouseLeave={handleMouseLeaveLog}
          className={`flex-1 min-h-0 overflow-y-scroll overflow-x-hidden px-4 py-3 bg-[var(--bg-deep)] font-mono text-[11px] leading-4 terminal-scroll ${showScroll ? "" : "scrollbar-hidden"
            }`}
        >
          {lines.map((line, i) => (
            <div key={i} className="text-gray-200 whitespace-pre-wrap break-words">
              {highlightMatches(line, searchQuery)}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/* ---------------------------------------------- */
const buildLogArray = (
  item?: DownloadItem,
  format?: string,
  quality?: string,
  outputDir?: string,
  lines: string[] = [],
  includeHeader: boolean = true,
  translate: (key: string, fallback?: string) => string = (_key, fallback) => fallback ?? ""
): string[] => {
  if (!item) return [translate("terminal.log.noSelection", "No download selected.")];

  if (!includeHeader) {
    // Terminal mode → sadece gerçek loglar
    return [...lines];
  }

  // ArcFall Mode Header
  const pausedLabel = item.paused ? ` ${translate("terminal.log.header.paused", "(paused)")}` : "";
  const header: string[] = [
    `${translate("terminal.log.header.id", "Download ID")}: ${item.id}`,
    `${translate("terminal.log.header.url", "URL")}: ${item.url}`,
    ``,
    `${translate("terminal.log.header.output", "Output")}: ${item.outputDir || outputDir || "-"}`,
    `${translate("terminal.log.header.format", "Format")}: ${item.format || format || "-"}`,
    `${translate("terminal.log.header.quality", "Quality")}: ${item.quality || quality || "-"}`,
    ``,
    `${translate("terminal.log.header.status", "Status")}: ${item.status}${pausedLabel}`,
    `${translate("terminal.log.header.progress", "Progress")}: ${Math.round(item.percent || 0)}% | ${translate("terminal.log.header.speed", "Speed")}: ${item.speed || "~"
    } | ${translate("terminal.log.header.eta", "ETA")}: ${item.eta || "~"} | ${translate("terminal.log.header.elapsed", "Elapsed")}: ${item.elapsed || "~"}`,
    ``,
    "----",
    "",
  ];

  return [...header, ...lines];
};
