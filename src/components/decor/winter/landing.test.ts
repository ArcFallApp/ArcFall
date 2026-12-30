import { afterEach, describe, expect, it, vi } from "vitest";
import { stepLanders, type Flake, type LanderState } from "./landing";
import { addSnowTarget, resetSnowTargets, snowTargets, type SnowTarget } from "./snowTargets";

const target = (o: Partial<SnowTarget> = {}): SnowTarget => ({
  rect: () => ({ left: 0, top: 100, width: 200 }),
  surfaceY: () => 0,
  chance: 1,
  landFade: 0.8,
  land: vi.fn(),
  ...o
});
const flake = (o: Partial<Flake> = {}): Flake => ({ x: 50, y: 90, r: 1, vy: 100, ph: 0, land: 0, done: new Set(), ...o });
const step = (s: LanderState, targets: SnowTarget[], dt = 0.033, rate = 0, rand = () => 0.5) =>
  stepLanders(s, { dt, t: 0, width: 800, height: 600, rate, targets, rand });

afterEach(() => resetSnowTargets());

describe("stepLanders", () => {
  it("a long frame counts as 33 ms; the flake lands once when it crosses the surface", () => {
    const t = target();
    const s: LanderState = { flakes: [flake()], acc: 0 };
    step(s, [t], 0.2);
    expect(s.flakes[0].y).toBeCloseTo(93.3, 1);
    expect(t.land).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) step(s, [t]);
    expect(t.land).toHaveBeenCalledTimes(1);
    const [x, y] = (t.land as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(Math.abs(x - 50)).toBeLessThan(2);
    expect(y).toBe(0);
    expect(s.flakes[0].land).toBeGreaterThan(0);
    expect(s.flakes[0].y).toBe(100);
  });

  it("a flake that misses its chance never tries that target again and leaves past the bottom", () => {
    const t = target({ chance: 0 });
    const s: LanderState = { flakes: [flake()], acc: 0 };
    for (let i = 0; i < 300; i++) step(s, [t]);
    expect(t.land).not.toHaveBeenCalled();
    expect(s.flakes.length).toBe(0);
  });

  it("a landed flake fades out and goes away", () => {
    const t = target();
    const s: LanderState = { flakes: [flake()], acc: 0 };
    for (let i = 0; i < 6; i++) step(s, [t]);
    expect(s.flakes.length).toBe(1);
    for (let i = 0; i < 30; i++) step(s, [t]);
    expect(s.flakes.length).toBe(0);
  });

  it("a target without a rect (Türük gone) is skipped", () => {
    const t = target({ rect: () => null });
    const s: LanderState = { flakes: [flake()], acc: 0 };
    expect(() => { for (let i = 0; i < 10; i++) step(s, [t]); }).not.toThrow();
    expect(t.land).not.toHaveBeenCalled();
  });

  it("spawns rate × time flakes, inside the window's margins", () => {
    const s: LanderState = { flakes: [], acc: 0 };
    let born = 0;
    for (let i = 0; i < 30; i++) {
      const before = s.flakes.length;
      stepLanders(s, { dt: 0.033, t: 0, width: 800, height: 600, rate: 14, targets: [], rand: Math.random });
      born += s.flakes.length - before;
    }
    expect(Math.abs(born - 14 * 0.99)).toBeLessThanOrEqual(1);
    // Drift is 8 px/s plus a sway of up to ±12 px/s: from 4 px/s left to 20 px/s right, for at most
    // the 0.99 s these steps cover.
    for (const f of s.flakes) {
      expect(f.x).toBeGreaterThanOrEqual(60 - 4 * 0.99);
      expect(f.x).toBeLessThanOrEqual(740 + 20 * 0.99);
    }
  });
});

describe("snowTargets", () => {
  it("the function addSnowTarget returns takes the target away", () => {
    const off = addSnowTarget(target());
    expect(snowTargets().length).toBe(1);
    off();
    expect(snowTargets().length).toBe(0);
  });

  it("keeps its flake list from frame to frame instead of making a new one", () => {
    const s: LanderState = { flakes: [flake(), flake({ y: 700 })], acc: 0 };
    const list = s.flakes;
    step(s, [target()]);
    step(s, [target()]);
    expect(s.flakes).toBe(list);
    expect(s.flakes).toHaveLength(1);
  });

  it("a covered target takes no snow: the flake falls on past it", () => {
    const t = target({ open: () => false });
    const s: LanderState = { flakes: [flake()], acc: 0 };
    for (let i = 0; i < 6; i++) step(s, [t]);
    expect(t.land).not.toHaveBeenCalled();
    expect(s.flakes[0].land).toBe(0);
    expect(s.flakes[0].y).toBeGreaterThan(100);
  });
});
