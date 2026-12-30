import { describe, expect, it } from "vitest";
import { doneSparkAlpha, doneTone, seedDoneSparks, stepDoneSpark, type DoneSpark } from "./doneSpark";

describe("doneTone", () => {
  it("plain has no sparks", () => {
    expect(doneTone("plain").n).toBe(0);
    expect(doneTone("plain").cols).toEqual([]);
  });

  it("gold lights the edge gold", () => {
    expect(doneTone("gold").edge).toBe("224,184,90");
  });

  it("red-white sparks are the line's red and white", () => {
    expect(doneTone("redWhite").cols).toEqual(["227,10,23", "255,255,255"]);
  });
});

describe("seedDoneSparks", () => {
  it("sixteen firuze sparks from the canvas middle, every fourth a star", () => {
    const p = seedDoneSparks(doneTone("firuze"), () => 0.5);
    expect(p).toHaveLength(16);
    expect(p[0].star).toBe(true);
    expect(p[1].star).toBe(false);
    expect(p[0].col).toBe("127,221,230");
    expect(p[1].col).toBe("255,255,255");
    expect(p[0].s).toBeCloseTo(1.55);
    expect(p[0].life).toBeCloseTo(875);
    expect(p[0].vx).toBeCloseTo(0);
    expect(p[0].vy).toBeCloseTo(-2.05);
    expect(p[0].x).toBe(80);
    expect(p[0].y).toBe(60);
  });

  it("plain seeds none", () => {
    expect(seedDoneSparks(doneTone("plain"))).toEqual([]);
  });
});

describe("stepDoneSpark", () => {
  it("slows and falls a little each frame", () => {
    const p: DoneSpark = { x: 0, y: 0, vx: 1, vy: 1, s: 1, star: false, col: "", life: 1000 };
    stepDoneSpark(p, 1);
    expect(p.vx).toBeCloseTo(0.94);
    expect(p.vy).toBeCloseTo(0.99);
    expect(p.x).toBeCloseTo(0.94);
    expect(p.y).toBeCloseTo(0.99);
  });
});

describe("doneSparkAlpha", () => {
  const p: DoneSpark = { x: 0, y: 0, vx: 0, vy: 0, s: 1, star: false, col: "", life: 800 };
  it("fades out over its life", () => {
    expect(doneSparkAlpha(p, 0)).toBe(1);
    expect(doneSparkAlpha(p, 400)).toBeCloseTo(0.5);
    expect(doneSparkAlpha(p, 800)).toBe(0);
  });
});
