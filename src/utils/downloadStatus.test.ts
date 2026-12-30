import { describe, expect, it } from "vitest";
import { completedNoticeKey, completedStatusKey } from "./downloadStatus";

describe("completedStatusKey", () => {
  it("an archive-skipped download says so; others say completed", () => {
    expect(completedStatusKey({ skipped: "archive" })).toBe("gridView.status.archived");
    expect(completedStatusKey({})).toBe("gridView.status.completed");
  });
});

describe("completedNoticeKey", () => {
  it("an archive-skipped download does not say it finished", () => {
    expect(completedNoticeKey({ skipped: "archive" })).toBe("notification.messages.downloadSkippedArchive");
    expect(completedNoticeKey({})).toBe("notification.messages.downloadFinished");
  });
});

describe("a trial (Try without downloading)", () => {
  it("dry_run_status_text", () => {
    expect(completedStatusKey({ skipped: "dryRun" })).toBe("gridView.status.dryRun");
    expect(completedNoticeKey({ skipped: "dryRun" })).toBe("notification.messages.trialFinished");
  });
});
