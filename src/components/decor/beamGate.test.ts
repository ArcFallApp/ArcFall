import { beforeEach, describe, expect, it } from "vitest";
import { BEAM_GAP_MS, resetBeamGate, takeAutoBeam, takeHoverBeam } from "./beamGate";

describe("beamGate", () => {
  beforeEach(resetBeamGate);

  it("passes once by itself a day, then only on hover at least 10 s apart", () => {
    expect(BEAM_GAP_MS).toBe(10_000);
    expect(takeAutoBeam("2026-10-29", 0)).toBe(true);
    expect(takeAutoBeam("2026-10-29", 60_000)).toBe(false);
    expect(takeHoverBeam(5_000)).toBe(false);
    expect(takeHoverBeam(10_000)).toBe(true);
    expect(takeHoverBeam(12_000)).toBe(false);
    expect(takeAutoBeam("2026-10-30", 30_000)).toBe(true);
  });

  it("an auto pass refused by the gap still counts the day: a later showing does not replay it", () => {
    expect(takeHoverBeam(0)).toBe(true);
    expect(takeAutoBeam("2026-10-29", 3_000)).toBe(false);
    expect(takeAutoBeam("2026-10-29", 60_000)).toBe(false);
  });

  it("a hover first is allowed", () => {
    expect(takeHoverBeam(0)).toBe(true);
  });
});
