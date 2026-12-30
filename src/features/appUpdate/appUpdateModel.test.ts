import { describe, expect, it } from "vitest";
import { formatMb, remainingSeconds, toNotes, topHighlights } from "./appUpdateModel";

const side = (n: number) => ({
  title: "t",
  intro: "i",
  highlights: Array.from({ length: n }, (_, i) => ({ icon: "star" as const, title: `h${i}`, text: "x" })),
  fixes: []
});
const notes = (version: string) => ({ version, date: "2026-12-30", tr: side(5), en: side(5) });

describe("appUpdateModel", () => {
  it("formats sizes in MB with one decimal, Turkish with a comma", () => {
    expect(formatMb(22_440_000, "turkish")).toBe("21,4 MB");
    expect(formatMb(22_440_000, "english")).toBe("21.4 MB");
  });

  it("keeps at most three highlights", () => {
    expect(topHighlights(side(5)).map(h => h.title)).toEqual(["h0", "h1", "h2"]);
    expect(topHighlights(side(2))).toHaveLength(2);
  });

  it("accepts notes only when they are valid and for this version", () => {
    expect(toNotes(notes("1.0.1"), "1.0.1")?.version).toBe("1.0.1");
    expect(toNotes(notes("1.0.0"), "1.0.1")).toBeNull();
    expect(toNotes({ junk: true }, "1.0.1")).toBeNull();
    expect(toNotes(null, "1.0.1")).toBeNull();
  });

  it("estimates the time left from the last five seconds", () => {
    const MB = 1024 * 1024;
    expect(remainingSeconds([{ t: 0, received: 0 }], 10 * MB)).toBeNull();
    expect(remainingSeconds([{ t: 0, received: 0 }, { t: 5000, received: 5 * MB }], 10 * MB)).toBe(5);
    // An old slow sample outside the window is ignored.
    expect(
      remainingSeconds([{ t: 0, received: 0 }, { t: 10_000, received: 1 * MB }, { t: 15_000, received: 6 * MB }], 11 * MB)
    ).toBe(5);
    expect(remainingSeconds([{ t: 0, received: 3 }, { t: 1000, received: 3 }], 10)).toBeNull();
  });
});
