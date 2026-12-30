import { describe, expect, it } from "vitest";
import { beamMaskAlpha } from "./beamMask";

const fill = (w: number, h: number, px: [number, number, number, number]) => {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) a.set(px, i * 4);
  return a;
};

describe("beamMaskAlpha", () => {
  it("an opaque red stone away from any edge gets the base light plus its highlight", () => {
    const out = beamMaskAlpha(fill(3, 3, [255, 0, 0, 255]), 3, 3);
    expect(out.length).toBe(9);
    // edge 0 (all neighbours opaque), L = 0.3, stone 1
    const expected = Math.min(1, 0.16 + Math.pow(0.3, 2.2) * 0.55) * 255;
    expect(Math.abs(out[4] - expected)).toBeLessThanOrEqual(1);
  });

  it("black shadow takes no light", () => {
    expect(beamMaskAlpha(fill(3, 3, [0, 0, 0, 255]), 3, 3)[4]).toBe(0);
  });

  it("transparent pixels take no light", () => {
    expect(beamMaskAlpha(fill(3, 3, [255, 0, 0, 0]), 3, 3)[4]).toBe(0);
  });

  it("a letter edge is brighter than the inside", () => {
    // 9x1 strip: opaque red with a transparent hole at x=0; x=2 sees the hole in its ring (R=2), x=6 does not.
    const w = 9, h = 1;
    const px = fill(w, h, [255, 0, 0, 255]);
    px.set([0, 0, 0, 0], 0);
    const out = beamMaskAlpha(px, w, h);
    expect(out[2]).toBeGreaterThan(out[6]);
  });
});
