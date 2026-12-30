import { TOOL_DISPLAY_NAMES, TOOL_ORDER, problemsOf, shortVersion, toolsToInstall } from "../../features/dependencies/dependencyModel";
import type { DepsProgress, DepsScanResult, ToolName, ToolReport } from "../../lib/ipc/types";

// Exactly the pages allowed by the backend's external link policy (INSTALL_GUIDE_URLS).
const INSTALL_GUIDE_URLS: Record<ToolName, string> = {
  ytdlp: "https://github.com/yt-dlp/yt-dlp/releases/latest",
  deno: "https://github.com/denoland/deno/releases/latest",
  ffmpeg: "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest"
};

const GUIDE_STEP_COUNT = 3;

const MB = 1024 * 1024;
const toMb = (bytes: number) => (bytes / MB).toFixed(1);

export interface DependencyModalProps {
  open: boolean;
  scan: DepsScanResult | null;
  sizes: Record<string, number>;
  guideOpen: boolean;
  installing: boolean;
  progress: Partial<Record<ToolName, DepsProgress>>;
  results: Partial<Record<ToolName, string | null>>;
  installError: string | null;
  queueBusy: boolean;
  t: (key: string) => string;
  onNotNow: () => void;
  onClose: () => void;
  onCancel: () => void;
  onToggleGuide: () => void;
  onInstall: () => void;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole);

function progressText(p: DepsProgress, t: DependencyModalProps["t"]): string {
  const phase = t(`modal.deps.phase.${p.phase}`);
  if (p.phase !== "download") return phase;
  if (p.total) {
    const percent = Math.min(100, Math.round((p.received / p.total) * 100));
    return `${phase} ${toMb(p.received)} / ${toMb(p.total)} MB (${percent}%)`;
  }
  return `${phase} ${toMb(p.received)} MB`;
}

function rowStatus(
  tool: ToolName,
  { installing, progress, results, t }: Pick<DependencyModalProps, "installing" | "progress" | "results" | "t">
) {
  if (tool in results) {
    const code = results[tool];
    return code === null ? (
      <span className="text-success">{t("modal.deps.installed")}</span>
    ) : (
      <span className="text-danger">{t(`modal.deps.error.${code}`)}</span>
    );
  }
  if (!installing) return null;
  const p = progress[tool];
  return <span className="text-gray-300">{p ? progressText(p, t) : t("modal.deps.waiting")}</span>;
}

function rowDescription(tool: ToolName, report: ToolReport | undefined, scan: DepsScanResult, sizes: Record<string, number>, t: DependencyModalProps["t"]) {
  const name = TOOL_DISPLAY_NAMES[tool];
  if (report?.state === "outdated") {
    return <span>{fill(t("modal.deps.outdated"), { tool: name, version: shortVersion(report.version) || "?" })}</span>;
  }
  if (report?.state === "ok") {
    if (tool === "ytdlp" && scan.ytdlpUpdate) {
      return <span>{fill(t("modal.deps.update"), { version: scan.ytdlpUpdate })}</span>;
    }
    return (
      <span>
        <span className="text-white font-medium">{name}</span>{" "}
        <span className="text-gray-400">
          {shortVersion(report.version)} {report.source ? `(${t(`footer.deps.source.${report.source}`)})` : ""}
        </span>
      </span>
    );
  }
  const size = sizes[tool];
  return (
    <span>
      <span className="text-white font-medium">{name}</span>
      {size ? <span className="text-gray-400"> (~{Math.max(1, Math.round(size / MB))} MB)</span> : null}
      <span className="text-gray-400"> — {t(`modal.deps.reason.${tool}`)}</span>
    </span>
  );
}

export function DependencyModal(props: DependencyModalProps) {
  const { open, scan, sizes, guideOpen, installing, installError, queueBusy, t } = props;
  if (!open) return null;

  const planned = scan ? toolsToInstall(scan) : [];
  const hasProblems = scan ? problemsOf(scan.tools).length > 0 : false;
  // Planned tools, plus tools the last install finished (they leave the plan once the rescan sees them).
  const shown = scan
    ? planned.length > 0 || Object.keys(props.results).length > 0
      ? TOOL_ORDER.filter(tool => planned.includes(tool) || tool in props.results)
      : TOOL_ORDER
    : [];
  const guideTools = planned.length > 0 ? planned : TOOL_ORDER;
  const showInstall = planned.length > 0;

  return (
    <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-[1px] flex items-center justify-center px-4">
      <div className="bg-[var(--bg-card)] border border-[var(--line)] rounded-lg shadow-[0_18px_40px_rgba(0,0,0,0.45)] w-full max-w-md p-5 max-h-[85vh] overflow-y-auto">
        <div className="text-white font-semibold text-lg mb-3">
          {t(hasProblems ? "modal.deps.title" : "modal.deps.titleOk")}
        </div>

        {!scan ? (
          <div className="text-sm text-gray-300 mb-5">{t("footer.deps.checking")}</div>
        ) : (
          <ul className="text-sm text-gray-300 mb-4 flex flex-col gap-2">
            {shown.map(tool => {
              const report = scan.tools.find(r => r.tool === tool);
              const status = rowStatus(tool, props);
              return (
                <li key={tool} className="flex flex-col">
                  {rowDescription(tool, report, scan, sizes, t)}
                  {status && <span className="text-[12px]">{status}</span>}
                </li>
              );
            })}
          </ul>
        )}

        {installError && <div className="text-[12px] text-danger mb-4 break-words">{installError}</div>}

        {guideOpen && (
          <div className="border-t border-[var(--line)] pt-3 mb-4 flex flex-col gap-3 text-[13px] text-gray-300">
            {guideTools.map(tool => (
              <div key={tool}>
                <div className="text-white font-medium mb-1">{TOOL_DISPLAY_NAMES[tool]}</div>
                <ol className="list-decimal pl-5 flex flex-col gap-0.5">
                  {Array.from({ length: GUIDE_STEP_COUNT }, (_, i) => (
                    <li key={i}>{t(`modal.deps.guide.${tool}.${i + 1}`)}</li>
                  ))}
                </ol>
                <button
                  type="button"
                  className="mt-1 text-[var(--accent)] hover:underline underline-offset-2"
                  onClick={() => window.open(INSTALL_GUIDE_URLS[tool], "_blank")}
                >
                  {t("modal.deps.guide.open")}
                </button>
              </div>
            ))}
          </div>
        )}

        {showInstall && queueBusy && !installing && (
          <div className="text-[12px] text-warn mb-3 text-right">{t("modal.deps.queueBusy")}</div>
        )}

        <div className="flex justify-end gap-3">
          {installing ? (
            <button
              className="px-4 py-2 rounded-md border border-[var(--line-strong)] bg-transparent text-gray-200 hover:bg-white/5"
              onClick={props.onCancel}
            >
              {t("modal.deps.cancel")}
            </button>
          ) : hasProblems ? (
            <button
              className="px-4 py-2 rounded-md border border-[var(--line-strong)] bg-transparent text-gray-200 hover:bg-white/5"
              onClick={props.onNotNow}
            >
              {t("modal.deps.notNow")}
            </button>
          ) : (
            <button
              className="px-4 py-2 rounded-md border border-[var(--line-strong)] bg-transparent text-gray-200 hover:bg-white/5"
              onClick={props.onClose}
            >
              {t("modal.deps.close")}
            </button>
          )}
          <button
            className="px-4 py-2 rounded-md border border-[var(--line-strong)] bg-transparent text-gray-200 hover:bg-white/5"
            onClick={props.onToggleGuide}
          >
            {t("modal.deps.howTo")}
          </button>
          {showInstall && (
            <button
              className="px-4 py-2 rounded-md bg-[var(--accent-fill)] text-white font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
              disabled={installing || queueBusy}
              onClick={props.onInstall}
            >
              {t("modal.deps.install")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
