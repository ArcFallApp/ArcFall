import { describe, expect, it } from "vitest";
import { seedSparks, sparkAlpha, stepSpark, type Spark } from "./burstPlan";

const pixels = (w: number, h: number, rgba: [number, number, number, number]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set(rgba, i * 4);
  return d;
};
const rect = { left: 100, top: 50 };

describe("seedSparks", () => {
  it("a see-through image gives no sparks", () => {
    expect(seedSparks(pixels(10, 10, [255, 0, 0, 0]), 10, 10, rect)).toEqual([]);
  });
  it("a solid red stone gives the full 160", () => {
    expect(seedSparks(pixels(10, 10, [200, 30, 30, 255]), 10, 10, rect)).toHaveLength(160);
  });
  it("dark pixels are not the stone", () => {
    expect(seedSparks(pixels(10, 10, [40, 30, 30, 255]), 10, 10, rect)).toEqual([]);
  });
  it("draws each spark with its seeded position, colour and timing", () => {
    const [p] = seedSparks(pixels(10, 10, [200, 30, 30, 255]), 10, 10, rect, () => 0.5);
    expect(p.x).toBe(105);
    expect(p.y).toBe(55);
    expect(p.s).toBeCloseTo(2.6);
    expect(p.life).toBe(2600);
    expect(p.delay).toBe(225);
    expect(p.star).toBe(false);
    expect(p.tw).toBe(3);
    expect(p.col).toEqual([224, 184, 90]);
    // From the middle (angle 0): straight out sideways, lifted up.
    expect(p.vx).toBeCloseTo((0.35 + 0.55) * 1.4);
    expect(p.vy).toBeCloseTo(-0.5 - 0.6);
  });
});

describe("stepSpark and sparkAlpha", () => {
  const spark = (): Spark => ({ x: 0, y: 0, vx: 1, vy: -1, s: 2, star: false, life: 2000, delay: 0, tw: 0, col: [224, 184, 90] });
  it("slows and falls a little each frame", () => {
    const p = spark();
    stepSpark(p, 1);
    expect(p.vx).toBeCloseTo(0.985);
    expect(p.vy).toBeCloseTo(-0.985 + 0.012);
    expect(p.x).toBeCloseTo(0.985);
    expect(p.y).toBeCloseTo(-0.973);
  });
  it("fades in, twinkles and fades out", () => {
    const p = spark();
    expect(sparkAlpha(p, 0)).toBe(0);
    expect(sparkAlpha(p, 2000)).toBe(0);
    expect(sparkAlpha(p, 2500)).toBe(0);
    expect(sparkAlpha(p, 90)).toBeCloseTo(Math.min(1, 90 / 180) * (1 - 90 / 2000) * (0.65 + 0.35 * Math.sin(1)));
  });
});
