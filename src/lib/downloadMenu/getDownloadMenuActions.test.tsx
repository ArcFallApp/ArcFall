import { describe, expect, it, vi } from "vitest";
import { getDownloadMenuActions } from "./getDownloadMenuActions";
import type { DownloadItem } from "../../types";

const item = (over: Partial<DownloadItem> = {}): DownloadItem => ({
  id: "d1",
  url: "https://example.com/v",
  status: "completed",
  format: "mp4",
  quality: "1080p",
  title: "Clip",
  outputDir: "C:\\dl",
  ...over
});
const handlers = { onPlayStream: () => {}, onOpenLocation: () => {}, onDeleteFile: () => {} };
const disabledOf = (it: DownloadItem) =>
  Object.fromEntries(
    getDownloadMenuActions(it, k => k, handlers)
      .filter(a => a.type === "item")
      .map(a => [String((a as { key: string }).key).split(":")[0], Boolean((a as { disabled?: boolean }).disabled)])
  );

describe("completed card menu", () => {
  it("an archive-skipped card has no file to play, show or delete", () => {
    const d = disabledOf(item({ skipped: "archive" }));
    expect([d.play, d["open-location"], d["delete-file"]]).toEqual([true, true, true]);
  });

  it("a normal finished card keeps them", () => {
    const d = disabledOf(item({ localPath: "C:\\dl\\Clip.mp4" }));
    expect([d.play, d["open-location"], d["delete-file"]]).toEqual([false, false, false]);
  });
});

describe("Try without downloading", () => {
  const keysOf = (it: DownloadItem, h: Record<string, unknown>) =>
    getDownloadMenuActions(it, k => k, h)
      .filter(a => a.type === "item")
      .map(a => String((a as { key: string }).key).split(":")[0]);
  const onDryRun = () => {};

  it("dry_run_item_only_at_expert_on_finished_cards", () => {
    // The parent passes the handler only at Expert level: without it the item is not there.
    expect(keysOf(item(), {})).not.toContain("dry-run");
    for (const finished of [item(), item({ status: "error" }), item({ status: "cancelled" })]) {
      expect(keysOf(finished, { onDryRun }), finished.status).toContain("dry-run");
    }
    for (const busy of [item({ status: "downloading" }), item({ status: "queued" }), item({ status: "metadata" }), item({ status: "downloading", paused: true })]) {
      expect(keysOf(busy, { onDryRun }), String(busy.status)).not.toContain("dry-run");
    }
  });

  it("dry_run_card_file_actions_disabled", () => {
    const d = disabledOf(item({ skipped: "dryRun", dryRun: true }));
    expect([d.play, d["open-location"], d["delete-file"]]).toEqual([true, true, true]);
  });
});

describe("failed card: the fixes the grid card offers, for the list and terminal menus", () => {
  const fixes = {
    onRetryWithCookies: () => {},
    onPickFormat: () => {},
    onUpdateAndRetry: () => {},
    onInstallComponent: () => {}
  };
  const flagged = (over: Partial<DownloadItem> = {}) =>
    item({ status: "error", profileId: "p1", cookieRetry: true, formatPick: true, ytdlpUpdate: true, componentIssue: "ffmpeg", ...over });
  const itemsOf = (it: DownloadItem, h: Record<string, unknown>) =>
    getDownloadMenuActions(it, k => k, h).filter(a => a.type === "item") as Array<{ key: string; label: string; disabled?: boolean }>;
  const keysOf = (it: DownloadItem, h: Record<string, unknown>) => itemsOf(it, h).map(a => a.key.split(":")[0]);

  it("each fix its error asks for comes first, above Restart", () => {
    expect(keysOf(flagged(), { ...fixes, onRestart: () => {} }).slice(0, 5)).toEqual([
      "retry-cookies",
      "pick-format",
      "update-retry",
      "install-component",
      "restart"
    ]);
  });

  it("a fix shows only when its error asks for it and the view handles it", () => {
    const plain = keysOf(item({ status: "error", profileId: "p1" }), fixes);
    for (const k of ["retry-cookies", "pick-format", "update-retry", "install-component"]) expect(plain).not.toContain(k);
    const unhandled = keysOf(flagged(), {});
    for (const k of ["retry-cookies", "pick-format", "update-retry", "install-component"]) expect(unhandled).not.toContain(k);
  });

  it("cookies need the card's own profile, as on the grid card", () => {
    expect(keysOf(flagged({ profileId: undefined }), fixes)).not.toContain("retry-cookies");
  });

  it("a cancelled card offers no fix", () => {
    expect(keysOf(flagged({ status: "cancelled" }), fixes)).not.toContain("retry-cookies");
  });

  it("while yt-dlp is being updated the item says so and cannot be clicked again", () => {
    const update = itemsOf(flagged(), { ...fixes, updatingYtdlp: true }).find(a => a.key.startsWith("update-retry"));
    expect(update?.label).toBe("downloadCard.updating");
    expect(update?.disabled).toBe(true);
  });
});

describe("Follow channel", () => {
  const followOf = (it: DownloadItem, onFollowChannel?: (url: string) => void) =>
    getDownloadMenuActions(it, k => k, { onFollowChannel }).find(
      a => a.type === "item" && String(a.key).startsWith("follow-channel")
    ) as { onClick: () => void; label: string } | undefined;

  it("a channel job's menu offers to follow the channel", () => {
    const onFollowChannel = vi.fn();
    const action = followOf(item({ status: "downloading", url: "https://www.youtube.com/@bilim/videos" }), onFollowChannel);
    expect(action?.label).toBe("follow.followChannel");
    action!.onClick();
    expect(onFollowChannel).toHaveBeenCalledWith("https://www.youtube.com/@bilim/videos");
  });

  it("a video job's menu does not", () => {
    expect(followOf(item({ url: "https://www.youtube.com/watch?v=abc" }), vi.fn())).toBeUndefined();
  });
});
