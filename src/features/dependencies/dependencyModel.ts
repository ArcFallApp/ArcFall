import type { DepsScanResult, ToolName, ToolReport } from "../../lib/ipc/types";

export type Problem = { tool: ToolName; kind: "missing" | "outdated" };

export type FooterSummary =
  | { kind: "checking" }
  | { kind: "ok"; ytdlpVersion: string | null }
  | { kind: "one"; problem: Problem }
  | { kind: "many"; count: number }
  | { kind: "update"; version: string };

export const TOOL_ORDER: ToolName[] = ["ytdlp", "deno", "ffmpeg"];

export const TOOL_DISPLAY_NAMES: Record<ToolName, string> = {
  ytdlp: "yt-dlp",
  deno: "Deno",
  ffmpeg: "ffmpeg"
};

// The scan reports ffmpeg's whole banner line ("ffmpeg version X Copyright ...") and deno's whole
// --version output ("deno X (stable, ...)" plus v8/typescript lines); show only X.
export function shortVersion(version: string | null | undefined): string {
  if (!version) return "";
  const banner = /\bversion\s+(\S+)/.exec(version) ?? /^deno\s+(\S+)/.exec(version);
  return banner ? banner[1] : version;
}

export const problemKey =(p: Problem): string => `${p.tool}:${p.kind}`;

export function problemsOf(tools: ToolReport[]): Problem[] {
  const problems: Problem[] = [];
  for (const tool of TOOL_ORDER) {
    const report = tools.find(t => t.tool === tool);
    if (report && report.state !== "ok") problems.push({ tool, kind: report.state });
  }
  return problems;
}

export function footerSummary(scan: DepsScanResult | null): FooterSummary {
  if (!scan) return { kind: "checking" };
  const problems = problemsOf(scan.tools);
  if (problems.length > 1) return { kind: "many", count: problems.length };
  if (problems.length === 1) return { kind: "one", problem: problems[0] };
  if (scan.ytdlpUpdate) return { kind: "update", version: scan.ytdlpUpdate };
  const ytdlp = scan.tools.find(t => t.tool === "ytdlp");
  return { kind: "ok", ytdlpVersion: ytdlp?.version ?? null };
}

// An update never opens the dialog on its own; only a problem the user has not dismissed does.
export function shouldAutoOpen(problems: Problem[], dismissed: string[]): boolean {
  return problems.some(p => !dismissed.includes(problemKey(p)));
}

// What "İndir" installs: every problem tool, plus yt-dlp when a newer release exists — each once, in tool order.
export function toolsToInstall(scan: DepsScanResult): ToolName[] {
  const wanted = new Set<ToolName>(problemsOf(scan.tools).map(p => p.tool));
  if (scan.ytdlpUpdate) wanted.add("ytdlp");
  return TOOL_ORDER.filter(tool => wanted.has(tool));
}

const FINISHED_STATUSES = new Set(["completed", "cancelled", "error"]);

// True while the download list holds anything that may still run yt-dlp.
export function isQueueBusy(statuses: string[]): boolean {
  return statuses.some(status => !FINISHED_STATUSES.has(status));
}

// True while something is queued, fetching or downloading. Unlike isQueueBusy, a paused item does
// not count: "When done" does not wait for downloads the user stopped (or failed ones).
export function isQueueRunning(statuses: string[]): boolean {
  return statuses.some(status => status !== "paused" && !FINISHED_STATUSES.has(status));
}

export function dismissalAfterNotNow(problems: Problem[], dismissed: string[]): string[] {
  return [...new Set([...dismissed, ...problems.map(problemKey)])].sort();
}
