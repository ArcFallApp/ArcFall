import { describe, expect, it } from "vitest";
import qualityValues from "./quality-values.json";
import { RESOLUTION_OPTIONS, QUALITY_VALUES, getResolutionShortLabel } from "./resolutions";

describe("quality values", () => {
  it("the picker offers exactly the values Rust accepts, in order", () => {
    expect(QUALITY_VALUES).toEqual(qualityValues);
    expect(RESOLUTION_OPTIONS.map(o => o.value)).toEqual(qualityValues);
  });

  it("each label sits on its own value", () => {
    const byKey = Object.fromEntries(RESOLUTION_OPTIONS.map(o => [o.key, o.value]));
    expect(byKey.best_default).toBe("best");
    expect(byKey.best_video_only).toBe("bestvideo");
    for (const o of RESOLUTION_OPTIONS.filter(o => /^\d+p$/.test(o.key))) expect(o.value).toBe(o.key);
  });
});

describe("short labels for the quality button", () => {
  const t = ((key: string, fallback?: string) => fallback ?? key) as never;

  it("long presets get a short name that fits the button", () => {
    for (const o of RESOLUTION_OPTIONS) {
      const short = getResolutionShortLabel(o.value, t);
      expect(short.length).toBeGreaterThan(0);
      expect(short.length).toBeLessThanOrEqual(14);
    }
    expect(getResolutionShortLabel("best", t)).toBe("Best");
  });

  it("resolutions keep their own label", () => {
    expect(getResolutionShortLabel("1080p", t)).toBe("1080p");
  });

  it("an unknown value is shown as is", () => {
    expect(getResolutionShortLabel("weird", t)).toBe("weird");
  });
});
