import { describe, expect, it } from "vitest";
import { TURUK_SNOW_SRC, TURUK_SURFACE, surfaceAt } from "./turukSurface";

describe("Türük's stone top surface", () => {
  it("has one row per source column: -1 or a row of the 720×341 image", () => {
    expect(TURUK_SNOW_SRC).toEqual({ w: 720, h: 341 });
    expect(TURUK_SURFACE.length).toBe(720);
    for (const v of TURUK_SURFACE) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v === -1 || (v >= 0 && v <= 340)).toBe(true);
    }
    expect(TURUK_SURFACE.filter(v => v >= 0).length).toBeGreaterThanOrEqual(500);
  });

  it("scales to the drawn size; none outside the image", () => {
    expect(surfaceAt(-1, 330, 156)).toBeNull();
    expect(surfaceAt(1000, 330, 156)).toBeNull();
    const col = TURUK_SURFACE.findIndex(v => v >= 0);
    const y = surfaceAt(Math.ceil((col * 330) / 720) + 1, 330, 156);
    expect(y).not.toBeNull();
    expect(y!).toBeGreaterThanOrEqual(0);
    expect(y!).toBeLessThanOrEqual(156);
  });
});
