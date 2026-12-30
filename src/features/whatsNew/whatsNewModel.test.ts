import { describe, expect, it, vi } from "vitest";
import { compareVersions, notesUpTo, splitHighlights, startupDecision, type ReleaseNotes } from "./whatsNewModel";
import { parseReleaseNotes } from "./releaseNotes";

const note = (version: string): ReleaseNotes => ({
  version,
  date: "2026-12-22",
  tr: { title: "t", intro: "i", highlights: [{ icon: "star", title: "a", text: "b" }], fixes: [] },
  en: { title: "t", intro: "i", highlights: [{ icon: "star", title: "a", text: "b" }], fixes: [] }
});
const all = [note("1.0.0"), note("1.1.0"), note("1.2.0")];

describe("whatsNewModel", () => {
  it("compares numerically", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });
  it("first install: nothing shown, marked seen", () =>
    expect(startupDecision(null, "1.2.0", all)).toEqual({ show: [], markSeen: true }));
  it("same version: nothing", () =>
    expect(startupDecision("1.2.0", "1.2.0", all)).toEqual({ show: [], markSeen: false }));
  it("downgrade: nothing, not marked", () =>
    expect(startupDecision("1.3.0", "1.2.0", all)).toEqual({ show: [], markSeen: false }));
  it("skipped versions newest first", () =>
    expect(startupDecision("1.0.0", "1.2.0", all).show.map((n) => n.version)).toEqual(["1.2.0", "1.1.0"]));
  it("no notes for current: nothing, marked", () =>
    expect(startupDecision("1.0.0", "1.3.0", all)).toEqual({ show: [], markSeen: true }));
  it("notesUpTo excludes future notes", () =>
    expect(notesUpTo("1.1.0", all).map((n) => n.version)).toEqual(["1.1.0", "1.0.0"]));
  it("splits after four", () =>
    expect(splitHighlights([1, 2, 3, 4, 5, 6])).toEqual({ cards: [1, 2, 3, 4], more: [5, 6] }));
  it("skips invalid files", () => {
    const bad = vi.fn();
    const out = parseReleaseNotes({ "a.json": note("1.0.0"), "b.json": { version: "1.1.0" } }, bad);
    expect(out.map((n) => n.version)).toEqual(["1.0.0"]);
    expect(bad).toHaveBeenCalledWith("b.json", expect.anything());
  });
  it("shipped notes are valid", () => {
    const bad = vi.fn();
    expect(
      parseReleaseNotes(import.meta.glob("../../../releases/*.json", { eager: true, import: "default" }), bad).length
    ).toBeGreaterThan(0);
    expect(bad).not.toHaveBeenCalled();
  });
});
