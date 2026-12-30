import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { ArrowDown, CheckCheck, Copy, FileCode, Search, X } from "lucide-react";
import { ipc } from "./lib/ipc";
import { DropdownMenu } from "./components/ui/DropdownMenu";
import { IconBar, type IconConfig } from "./components/IconBar";
import { SearchPanel } from "./components/ui/SearchPanel";
import { useI18n } from "./hooks/useI18n";

type Props = {
  downloadId: string;
};

const MAX_LOG_LINES = 800;
type DownloadMeta = {
  url?: string;
  title?: string;
  outputDir?: string;
  format?: string;
  quality?: string;
  percent?: number;
  speed?: string;
  eta?: string;
  elapsed?: string;
  status?: string;
  paused?: boolean;
  totalSize?: string;
};

const buildArcFallHeaderFromMeta = (
  meta: DownloadMeta,
  downloadId: string,
  translate: (key: string, fallback?: string) => string = (_key, fallback) => fallback ?? ""
): string[] => {
  const pausedLabel = meta.paused ? ` ${translate("terminal.log.header.paused", "(paused)")}` : "";
  return [
    `Download ID: ${downloadId}`,
    `URL: ${meta.url || "-"}`,
    ``,
    `Output: ${meta.outputDir || "-"}`,
    `Format: ${meta.format || "-"}`,
    `Quality: ${meta.quality || "-"}`,
    ``,
    `Status: ${meta.status || "-"}${pausedLabel}`,
    `Progress: ${Math.round(meta.percent || 0)}% | Speed: ${meta.speed || "~"} | ETA: ${meta.eta || "~"} | Elapsed: ${meta.elapsed || "~"}`,
    ``,
    "----",
    "",
  ];
};

export function LogWindow({ downloadId }: Props) {
  const {t, rich} = useI18n();
  const [copied, setCopied] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [truncatedTotal, setTruncatedTotal] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [logMode, setLogMode] = useState<"raw" | "arcfall">("raw");
  const [logDropdownOpen, setLogDropdownOpen] = useState(false);
  const modeButtonRef = useRef<HTMLButtonElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const [meta, setMeta] = useState<DownloadMeta>({});

  const displayLines =
    logMode === "arcfall"
      ? buildArcFallHeaderFromMeta(meta, downloadId, t)
      : lines;


  useEffect(() => {
    let active = true;
    setTruncatedTotal(null);
    (async () => {
      try {
        const res = await ipc.getLogs({ id: downloadId });
        if (!active) return;
        if (Array.isArray(res?.lines)) {
          const total = res.lines.length;
          setTruncatedTotal(total > MAX_LOG_LINES ? total : null);
          setLines(res.lines.slice(-MAX_LOG_LINES));
        }
        if (res?.meta) {
          setMeta(prev => ({ ...prev, ...res.meta }));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [downloadId]);

  useEffect(() => {
    const unsubscribe = ipc.onDownload("download:log", payload => {
      if (payload.id !== downloadId) return;

      const line = payload.line;
      if (typeof line !== "string") return;

      setLines(prev => [...prev, line].slice(-MAX_LOG_LINES));
    });


    return () => unsubscribe?.();
  }, [downloadId]);

  useEffect(() => {
    const updateMeta = (payload: any) => {
      if (!payload || payload.id !== downloadId) return;
      setMeta(prev => ({
        ...prev,
        url: payload.url ?? prev.url,
        title: payload.title ?? prev.title,
        outputDir: payload.outputDir ?? prev.outputDir,
        format: payload.format ?? prev.format,
        quality: payload.quality ?? prev.quality,
        percent: typeof payload.percent === "number" ? payload.percent : prev.percent,
        speed: payload.speed ?? prev.speed,
        eta: payload.eta ?? prev.eta,
        elapsed: payload.elapsed ?? prev.elapsed,
        status: payload.status ?? prev.status,
        paused: typeof payload.paused === "boolean" ? payload.paused : prev.paused,
        totalSize: payload.totalSize ?? prev.totalSize
      }));
    };

    const unsubProgress = ipc.onDownload("download:progress", updateMeta);
    const unsubStatus = ipc.onDownload("download:status", updateMeta);
    const unsubComplete = ipc.onDownload("download:complete", updateMeta);
    const unsubError = ipc.onDownload("download:error", updateMeta);

    return () => {
      unsubProgress?.();
      unsubStatus?.();
      unsubComplete?.();
      unsubError?.();
    };
  }, [downloadId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !autoScroll) return;
    const scrollToBottom = () => {
      el.scrollTop = el.scrollHeight;
    };
    // run now and next frame to catch layout
    scrollToBottom();
    const id = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(id);
  }, [displayLines.length, autoScroll, logMode, searchQuery]);

  const copyAll = () => {
    if (!displayLines.length) return;
    navigator.clipboard
      .writeText(displayLines.join("\n"))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const highlightMatches = (text: string, query: string) => {
    if (!query.trim()) return text;
    const regex = new RegExp(`(${escapeRegex(query)})`, "gi");
    return text.split(regex).map((chunk, i) =>
      chunk.toLowerCase() === query.toLowerCase() ? (
        <span key={i} className="bg-warn/30 text-[var(--warn-soft)] font-semibold px-0.5 rounded">
          {chunk}
        </span>
      ) : (
        chunk
      )
    );
  };

  const ICONS: IconConfig[] = [
    {
      id: "logMode",
      icon: <FileCode size={17} />,
      tooltip: t("terminal.tooltip.logOptions"),
      externalRef: modeButtonRef,
      onClick: () => setLogDropdownOpen(prev => !prev),
      placement: "bottom",
      showArrow: false,
      tooltipOffset: 10
    },
    {
      id: "autoscroll",
      icon: <ArrowDown size={17} className={autoScroll ? "" : "text-gray-500"} />,
      tooltip: autoScroll ? t("terminal.tooltip.autoscroll.disable") : t("terminal.tooltip.autoscroll.enable"),
      onClick: () => setAutoScroll(prev => !prev),
      placement: "bottom",
      showArrow: false
    },
    {
      id: "search",
      icon: <Search size={17} />,
      tooltip: t("terminal.tooltip.search"),
      externalRef: searchButtonRef,
      onClick: () => setSearchOpen(prev => !prev),
      placement: "bottom",
      showArrow: false
    },
    {
      id: "copy",
      icon: copied ? <CheckCheck size={17} /> : <Copy size={17} />,
      tooltip: copied ? t("terminal.tooltip.copyLog.copied") : t("terminal.tooltip.copyLog.copy"),
      onClick: copyAll,
      placement: "bottom",
      showArrow: false,
    }

  ];

  return (
    <div className="h-screen bg-[var(--bg-deep)] text-[var(--text-primary)] flex flex-col">
      <header className="sticky top-0 z-20 h-12 px-4 border-b border-[var(--line-soft)] flex items-center justify-between select-none drag bg-[var(--bg-deep)]">
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-gray-200">
            {meta.title?.trim() || meta.url?.trim() || downloadId}
          </span>
          {meta.paused && (
            <span className="shrink-0 inline-flex items-center rounded-full border border-[rgb(var(--accent-rgb)/0.4)] bg-[rgb(var(--accent-rgb)/0.1)] px-2 py-[2px] text-[10px] font-medium leading-none text-[var(--accent)]">
              {t("terminal.status.paused")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 no-drag">
          <IconBar icons={ICONS} />
          <button
            onClick={() => ipc.windowAction("close")}
            className="h-10 w-10 flex items-center justify-center rounded-md text-[var(--accent)] transition no-drag"
            aria-label={t("common.close")}
          >
            <X size={20} />
          </button>
        </div>
      </header>

      <SearchPanel
        open={searchOpen}
        anchorRef={searchButtonRef}
        onClose={() => setSearchOpen(false)}
        title={t("terminal.search.title")}
        value={searchQuery}
        onChange={setSearchQuery}
        placeholder={t("terminal.search.placeholder")}
        placement="bottom-end"
        offset={6}
      />

      <DropdownMenu
        open={logDropdownOpen}
        onClose={() => setLogDropdownOpen(false)}
        anchorRef={modeButtonRef}
        width={180}
        placement="bottom-end"
        offset={4}
        items={[
          {
            key: "raw",
            label: t("terminal.tooltip.logMode.terminal"),
            onSelect: () => {
              setLogMode("raw");
              setLogDropdownOpen(false);
            },
            active: logMode === "raw"
          },
          {
            key: "arcfall",
            label: t("terminal.tooltip.logMode.arcfall"),
            onSelect: () => {
              setLogMode("arcfall");
              setLogDropdownOpen(false);
            },
            active: logMode === "arcfall"
          }
        ]}
      />


      <main
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3 font-mono text-[12px] leading-5 whitespace-pre-wrap bg-[var(--bg-deep)]"
      >
        {loading && <div className="text-gray-400 pb-2">{t("terminal.log.loading")}</div>}
        {!loading && truncatedTotal != null && (
          <div className="mb-2 rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] px-2 py-1 text-[11px] text-warn">
            {rich("terminal.log.truncated", { values: { shown: MAX_LOG_LINES, total: truncatedTotal } })}
          </div>
        )}
        {!loading && !lines.length && (
          <div className="text-gray-400 pb-2">{t("terminal.log.downloadLog")}</div>
        )}
        {displayLines.map((line, idx) => (
          <div key={idx} className="text-gray-100 break-words">
            {highlightMatches(line, searchQuery)}
          </div>
        ))}
      </main>
    </div>
  );
}
