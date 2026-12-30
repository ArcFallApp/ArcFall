import { ReactNode, useRef, useState } from "react";
import { Loader2, CheckCheck, X, AlertTriangle, Moon, Power } from "lucide-react";
import { ProgressBar } from "../ProgressBar";
import { Tooltip } from "../Tooltip";
import { useI18n } from "../../hooks/useI18n";
import { TOOL_DISPLAY_NAMES, shortVersion, type FooterSummary } from "../../features/dependencies/dependencyModel";
import type { PowerAction, ToolReport } from "../../lib/ipc/types";

interface Props {
  itemsCount: number;
  avgProgress: number;
  hasError: boolean;
  hasPaused: boolean;
  summary: FooterSummary;
  tools: ToolReport[];
  onOpenDependencies: () => void;
  profileSelector: ReactNode;
  /** The timer's action and tooltip; a small mark while one is set. */
  whenDone?: { action: PowerAction; title: string } | null;
}

// The shared Tooltip puts its top edge `offset` px above the anchor, so a bubble that must sit
// above the footer gets an offset of its own height plus a gap (fixed line height, one line per tool).
const TOOLTIP_LINE_PX = 18;
const TOOLTIP_PADDING_PX = 12;
const TOOLTIP_GAP_PX = 10;

const problemButtonClass = "flex items-center gap-1 hover:underline underline-offset-2";

function DependencySummary({
  summary,
  tools,
  onOpenDependencies
}: Pick<Props, "summary" | "tools" | "onOpenDependencies">) {
  const { t } = useI18n();
  const okRef = useRef<HTMLSpanElement>(null);
  const [okHover, setOkHover] = useState(false);

  switch (summary.kind) {
    case "checking":
      return (
        <span className="flex items-center gap-1 text-gray-300">
          <Loader2 className="animate-spin text-[var(--accent)]" size={12} />
          <span> {t("footer.deps.checking")} </span>
        </span>
      );
    case "ok":
      return (
        <>
          <span
            ref={okRef}
            className="flex items-center gap-1 text-gray-300"
            onMouseEnter={() => setOkHover(true)}
            onMouseLeave={() => setOkHover(false)}
          >
            <CheckCheck size={13} className="text-success" />
            <span>yt-dlp {summary.ytdlpVersion ?? ""} </span>
          </span>
          <Tooltip
            anchorRef={okRef}
            open={okHover}
            placement="top"
            arrowAlign="start"
            showArrow={false}
            animate={false}
            offset={tools.length * TOOLTIP_LINE_PX + TOOLTIP_PADDING_PX + TOOLTIP_GAP_PX}
          >
            {tools.map(tool => (
              <span key={tool.tool} className="block whitespace-nowrap leading-[18px]">
                {TOOL_DISPLAY_NAMES[tool.tool]} {shortVersion(tool.version)}{" "}
                {tool.source ? `(${t(`footer.deps.source.${tool.source}`)})` : ""}
              </span>
            ))}
          </Tooltip>
        </>
      );
    case "one": {
      const name = TOOL_DISPLAY_NAMES[summary.problem.tool];
      const missing = summary.problem.kind === "missing";
      return (
        <button
          type="button"
          className={`${problemButtonClass} ${missing ? "text-[var(--err)]" : "text-warn"}`}
          onClick={onOpenDependencies}
        >
          {missing ? <X size={13} /> : <AlertTriangle size={13} />}
          <span>{t(missing ? "footer.deps.missing" : "footer.deps.outdated").replace("{tool}", name)}</span>
        </button>
      );
    }
    case "many":
      return (
        <button type="button" className={`${problemButtonClass} text-[var(--err)]`} onClick={onOpenDependencies}>
          <X size={13} />
          <span>{t("footer.deps.many").replace("{count}", String(summary.count))}</span>
        </button>
      );
    case "update":
      return (
        <button type="button" className={`${problemButtonClass} text-warn`} onClick={onOpenDependencies}>
          <AlertTriangle size={13} />
          <span>{t("footer.deps.update")}</span>
        </button>
      );
  }
}

export function FooterStatus({
  itemsCount,
  avgProgress,
  hasError,
  hasPaused,
  summary,
  tools,
  onOpenDependencies,
  profileSelector,
  whenDone = null
}: Props) {
  const { t } = useI18n();
  const WhenDoneIcon = whenDone?.action === "shutdown" ? Power : Moon;
  return (
    <footer className="h-10 border-t border-[var(--line-soft)] px-4 flex items-center justify-between text-[12px] text-gray-400 bg-[var(--bg-deep)] sticky bottom-0 z-50">
      {itemsCount > 0 && (
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 w-full max-w-xl px-4">
          <ProgressBar
            value={avgProgress}
            color={hasError ? "var(--state-err)" : hasPaused ? "var(--state-pause)" : "var(--state-ok)"}
            wave
          />
        </div>
      )}
      <div className="flex items-center gap-2 text-[12px] min-w-[220px] flex-1">
        {whenDone && (
          <span
            role="img"
            title={whenDone.title}
            aria-label={whenDone.title}
            className="flex items-center text-[var(--accent)]"
          >
            <WhenDoneIcon size={13} />
          </span>
        )}
        {itemsCount > 0 ? null : (
          <DependencySummary summary={summary} tools={tools} onOpenDependencies={onOpenDependencies} />
        )}
      </div>
      <div className="flex items-center gap-3 relative z-10">{profileSelector}</div>
    </footer>
  );
}
