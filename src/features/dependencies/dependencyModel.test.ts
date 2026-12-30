import { describe, expect, it } from "vitest";
import type { DepsScanResult, ToolReport } from "../../lib/ipc/types";
import {
  dismissalAfterNotNow,
  footerSummary,
  isQueueBusy,
  isQueueRunning,
  problemsOf,
  shortVersion,
  shouldAutoOpen,
  toolsToInstall
} from "./dependencyModel";

const ok = (tool: ToolReport["tool"], version: string | null = "1.0"): ToolReport => ({
  tool,
  state: "ok",
  version,
  source: "app"
});
const scan = (tools: ToolReport[], ytdlpUpdate: string | null = null): DepsScanResult => ({ tools, ytdlpUpdate });
const allOk = (): ToolReport[] => [ok("ytdlp", "2026.12.06"), ok("deno"), ok("ffmpeg")];

describe("problemsOf", () => {
  it("lists problems in ytdlp, deno, ffmpeg order", () => {
    const tools: ToolReport[] = [
      { tool: "ffmpeg", state: "missing" },
      { tool: "deno", state: "outdated" },
      ok("ytdlp")
    ];
    expect(problemsOf(tools)).toEqual([
      { tool: "deno", kind: "outdated" },
      { tool: "ffmpeg", kind: "missing" }
    ]);
  });
});

describe("footerSummary", () => {
  it("is checking before the first scan", () => {
    expect(footerSummary(null)).toEqual({ kind: "checking" });
  });
  it("is ok with the yt-dlp version", () => {
    expect(footerSummary(scan(allOk()))).toEqual({ kind: "ok", ytdlpVersion: "2026.12.06" });
  });
  it("names the single problem", () => {
    const tools = [ok("ytdlp"), ok("deno"), { tool: "ffmpeg", state: "missing" } as ToolReport];
    expect(footerSummary(scan(tools))).toEqual({ kind: "one", problem: { tool: "ffmpeg", kind: "missing" } });
  });
  it("counts several problems", () => {
    const tools = [ok("ytdlp"), { tool: "deno", state: "outdated" } as ToolReport, { tool: "ffmpeg", state: "missing" } as ToolReport];
    expect(footerSummary(scan(tools))).toEqual({ kind: "many", count: 2 });
  });
  it("reports a yt-dlp update when nothing else is wrong", () => {
    expect(footerSummary(scan(allOk(), "2027.01.10"))).toEqual({ kind: "update", version: "2027.01.10" });
  });
  it("lets a problem win over an update", () => {
    const tools = [ok("ytdlp"), ok("deno"), { tool: "ffmpeg", state: "missing" } as ToolReport];
    expect(footerSummary(scan(tools, "2027.01.10")).kind).toBe("one");
  });
});

describe("shouldAutoOpen", () => {
  const ffmpeg = { tool: "ffmpeg", kind: "missing" } as const;
  const deno = { tool: "deno", kind: "missing" } as const;
  it("stays closed when every problem was dismissed", () => {
    expect(shouldAutoOpen([ffmpeg], ["ffmpeg:missing"])).toBe(false);
  });
  it("opens for a new problem", () => {
    expect(shouldAutoOpen([ffmpeg, deno], ["ffmpeg:missing"])).toBe(true);
  });
  it("stays closed without problems", () => {
    expect(shouldAutoOpen([], [])).toBe(false);
  });
});

describe("dismissalAfterNotNow", () => {
  it("unions, de-duplicates and sorts", () => {
    expect(dismissalAfterNotNow([{ tool: "deno", kind: "missing" }], ["ffmpeg:missing"])).toEqual([
      "deno:missing",
      "ffmpeg:missing"
    ]);
    expect(dismissalAfterNotNow([{ tool: "deno", kind: "missing" }], ["deno:missing"])).toEqual(["deno:missing"]);
  });
});

describe("toolsToInstall", () => {
  it("lists every problem tool in order", () => {
    const tools: ToolReport[] = [
      { tool: "ffmpeg", state: "missing" },
      { tool: "deno", state: "outdated" },
      ok("ytdlp")
    ];
    expect(toolsToInstall(scan(tools))).toEqual(["deno", "ffmpeg"]);
  });
  it("adds yt-dlp once when only an update exists", () => {
    expect(toolsToInstall(scan(allOk(), "2027.01.10"))).toEqual(["ytdlp"]);
  });
  it("does not duplicate yt-dlp when it is outdated and has an update", () => {
    const tools: ToolReport[] = [{ tool: "ytdlp", state: "outdated", version: "2026.01.01" }, ok("deno"), ok("ffmpeg")];
    expect(toolsToInstall(scan(tools, "2027.01.10"))).toEqual(["ytdlp"]);
  });
  it("puts the yt-dlp update first next to other problems", () => {
    const tools: ToolReport[] = [ok("ytdlp"), ok("deno"), { tool: "ffmpeg", state: "missing" }];
    expect(toolsToInstall(scan(tools, "2027.01.10"))).toEqual(["ytdlp", "ffmpeg"]);
  });
  it("is empty when everything is fine", () => {
    expect(toolsToInstall(scan(allOk()))).toEqual([]);
  });
});

describe("isQueueBusy", () => {
  it("is false for an empty or finished list", () => {
    expect(isQueueBusy([])).toBe(false);
    expect(isQueueBusy(["completed", "cancelled", "error"])).toBe(false);
  });
  it("is true when any item is still queued, running or paused", () => {
    expect(isQueueBusy(["completed", "queued"])).toBe(true);
    expect(isQueueBusy(["downloading"])).toBe(true);
    expect(isQueueBusy(["paused"])).toBe(true);
  });
});

describe("isQueueRunning", () => {
  it("leaves paused, failed and finished items out", () => {
    expect(isQueueRunning([])).toBe(false);
    expect(isQueueRunning(["paused", "error", "completed", "cancelled"])).toBe(false);
  });
  it("is true while something is queued, fetching or downloading", () => {
    expect(isQueueRunning(["queued"])).toBe(true);
    expect(isQueueRunning(["metadata"])).toBe(true);
    expect(isQueueRunning(["downloading", "paused"])).toBe(true);
  });
});

describe("shortVersion", () => {
  it("reduces ffmpeg's banner line to the version token", () => {
    expect(
      shortVersion("ffmpeg version 7.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2025 the FFmpeg developers")
    ).toBe("7.1.1-essentials_build-www.gyan.dev");
  });
  it("reduces deno's multi-line --version output to the version token", () => {
    expect(
      shortVersion("deno 2.9.9 (stable, release, x86_64-pc-windows-msvc)\nv8 15.8.62.23-rusty\ntypescript 6.0.3")
    ).toBe("2.9.9");
  });
  it("keeps plain versions and empty values", () => {
    expect(shortVersion("2026.12.06")).toBe("2026.12.06");
    expect(shortVersion(null)).toBe("");
  });
});
