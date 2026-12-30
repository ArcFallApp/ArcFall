import { describe, expect, it } from "vitest";
import { buildSections } from "./sectionsChoice";

describe("buildSections", () => {
  it("chapters go with their title and times, ranges with times only", () => {
    const ch = [
      { title: "Intro", startSec: 0, endSec: 10 },
      { title: "", startSec: 10, endSec: 30 }
    ];
    expect(buildSections(ch, [0, 1], [{ start: "1:00", end: "" }], 600, true)).toEqual({
      items: [
        { title: "Intro", start: 0, end: 10 },
        { start: 10, end: 30 },
        { start: 60, end: 600 }
      ],
      exact: true
    });
  });
  it("blank end with unknown length stays null", () => {
    expect(buildSections([], [], [{ start: "5", end: "" }], null, false)?.items).toEqual([{ start: 5, end: null }]);
  });
  it("identical parts collapse, overlapping ones stay", () => {
    const rows = [
      { start: "1:00", end: "2:00" },
      { start: "1:00", end: "2:00" },
      { start: "1:30", end: "3:00" }
    ];
    expect(buildSections([], [], rows, 600, false)?.items).toEqual([
      { start: 60, end: 120 },
      { start: 90, end: 180 }
    ]);
  });
  it("bad and empty rows are skipped", () => {
    const rows = [
      { start: "x", end: "" },
      { start: "", end: "" },
      { start: "5", end: "6" }
    ];
    expect(buildSections([], [], rows, 600, false)?.items).toEqual([{ start: 5, end: 6 }]);
  });
  it("a chapter title Rust would refuse goes as a range", () => {
    const ch = [
      { title: "x".repeat(301), startSec: 0, endSec: 10 },
      { title: "a\nb", startSec: 10, endSec: 20 },
      { title: "   ", startSec: 20, endSec: 30 },
      { title: "x".repeat(300), startSec: 30, endSec: 40 }
    ];
    expect(buildSections(ch, [0, 1, 2, 3], [], 600, false)?.items).toEqual([
      { start: 0, end: 10 },
      { start: 10, end: 20 },
      { start: 20, end: 30 },
      { title: "x".repeat(300), start: 30, end: 40 }
    ]);
  });
  it("ranges that differ only under a second (same file name) are kept once", () => {
    const rows = [
      { start: "1:00.2", end: "2:00" },
      { start: "1:00.7", end: "2:00" },
      { start: "1:01", end: "2:00" }
    ];
    expect(buildSections([], [], rows, 600, false)?.items).toEqual([
      { start: 60.2, end: 120 },
      { start: 61, end: 120 }
    ]);
  });
  it("nothing chosen is null", () => {
    expect(buildSections([], [], [{ start: "", end: "" }], 600, false)).toBeNull();
  });
});
