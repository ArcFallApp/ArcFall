import { describe, expect, it } from "vitest";
import { formatYearBytes, formatYearSummary, trYearSuffix } from "./yearSummary";

const TR: Record<string, string> = {
  "decor.newYear.summary": "{y}{ek} ArcFall ile {n} dosya indirdin",
  "decor.newYear.summaryOne": "{y}{ek} ArcFall ile {n} dosya indirdin"
};
const EN: Record<string, string> = {
  "decor.newYear.summary": "In {y} you downloaded {n} files with ArcFall",
  "decor.newYear.summaryOne": "In {y} you downloaded {n} file with ArcFall"
};
const tr = (k: string) => TR[k] ?? k;
const en = (k: string) => EN[k] ?? k;

describe("trYearSuffix", () => {
  it("follows the last word read aloud", () => {
    const got = [2026, 2027, 2030, 2040, 2003, 2100, 2000, 2019].map(trYearSuffix);
    expect(got).toEqual(["’da", "’de", "’da", "’ta", "’te", "’de", "’de", "’da"]);
  });
});

describe("formatYearBytes", () => {
  it("gigabytes, one decimal under ten, in the screen's language", () => {
    expect(formatYearBytes(58e9, "turkish")).toBe("58 GB");
    expect(formatYearBytes(3.44e9, "turkish")).toBe("3,4 GB");
    expect(formatYearBytes(3.44e9, "english")).toBe("3.4 GB");
    expect(formatYearBytes(4e9, "turkish")).toBe("4 GB");
  });
  it("megabytes below a gigabyte, at least 1", () => {
    expect(formatYearBytes(5e8, "turkish")).toBe("500 MB");
    expect(formatYearBytes(1, "turkish")).toBe("1 MB");
  });
});

describe("formatYearSummary", () => {
  it("Turkish, with the size", () => {
    expect(formatYearSummary(tr, "turkish", 2026, { files: 342, bytes: 58e9 }))
      .toBe("2026’da ArcFall ile 342 dosya indirdin · 58 GB");
  });
  it("English, one file", () => {
    expect(formatYearSummary(en, "english", 2026, { files: 1, bytes: 2e6 }))
      .toBe("In 2026 you downloaded 1 file with ArcFall · 2 MB");
  });
  it("groups the count and leaves out a zero size", () => {
    expect(formatYearSummary(tr, "turkish", 2026, { files: 1234, bytes: 0 }))
      .toBe("2026’da ArcFall ile 1.234 dosya indirdin");
  });
  it("nothing downloaded: no line", () => {
    expect(formatYearSummary(tr, "turkish", 2026, { files: 0, bytes: 0 })).toBeNull();
  });
});
