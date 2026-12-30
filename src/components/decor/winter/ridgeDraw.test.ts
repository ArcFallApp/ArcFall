import { describe, expect, it } from "vitest";
import { RIDGE, createRidge, edgeY, smoothed } from "./ridge";
import { drawRidge, type Drop, type Glint } from "./ridgeDraw";

const { TOP, PAD } = RIDGE;

/** A canvas context that only records what was asked of it. */
function recorder() {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const grad = { addColorStop: () => {} };
  const g = new Proxy(
    {},
    {
      get: (_t, name: string) =>
        name === "createLinearGradient"
          ? () => grad
          : (...args: unknown[]) => {
              calls.push({ name, args });
            },
      set: () => true
    }
  ) as unknown as CanvasRenderingContext2D;
  const of = (name: string) => calls.filter(c => c.name === name).map(c => c.args);
  return { g, calls, of };
}

const flat = (width: number, h: number) => {
  const r = createRidge(width, () => 0.5);
  r.h.fill(h);
  return r;
};
const base = (r: ReturnType<typeof flat>, extra: Partial<Parameters<typeof drawRidge>[1]> = {}) => ({
  ridge: r,
  sm: smoothed(r),
  W: r.width + PAD * 2,
  H: TOP + 56,
  dpr: 2,
  t: 0,
  glints: null,
  drops: [] as Drop[],
  ...extra
});

describe("drawRidge", () => {
  it("clears the whole canvas at the screen's scale", () => {
    const { g, of } = recorder();
    drawRidge(g, base(flat(200, 3)));
    expect(of("setTransform")[0]).toEqual([2, 0, 0, 2, 0, 0]);
    expect(of("clearRect")[0]).toEqual([0, 0, 208, TOP + 56]);
  });

  it("the snow's top edge follows the ridge's height over the bar's rounded edge", () => {
    const r = flat(200, 0);
    r.h[100] = 5;
    const sm = smoothed(r);
    const { g, of } = recorder();
    drawRidge(g, base(r, { sm }));
    const lines = of("lineTo") as number[][];
    // The shadow is drawn first (1.4 px lower); the snow itself is the second pass.
    const at = (x: number) => lines.filter(([lx]) => lx === PAD + x).at(-1)!;
    expect(at(100)[1]).toBeCloseTo(TOP + edgeY(200, 100) - sm[100], 5);
    expect(at(0)[1]).toBeCloseTo(TOP + edgeY(200, 0), 5);
    expect(at(100)[1]).toBeLessThan(at(60)[1]);
  });

  it("glints only with motion, and only where the snow is deep enough", () => {
    // sin(0 * s + PI/2) = 1: fully lit at t = 0.
    const glints: Glint[] = [{ x: 0.5, p: Math.PI / 2, s: 1 }];
    const still = recorder();
    drawRidge(still.g, base(flat(200, 4), { glints: null }));
    expect(still.of("fillRect")).toHaveLength(0);
    const deep = recorder();
    drawRidge(deep.g, base(flat(200, 4), { glints }));
    expect(deep.of("fillRect").length).toBeGreaterThan(0);
    const thin = recorder();
    drawRidge(thin.g, base(flat(200, 1), { glints }));
    expect(thin.of("fillRect")).toHaveLength(0);
  });

  it("draws each melt drop where it is", () => {
    const { g, of } = recorder();
    drawRidge(g, base(flat(200, 3), { drops: [{ x: 50, y: 20, vy: 0, hang: 0.2, life: 1 }] }));
    const e = of("ellipse") as number[][];
    expect(e).toHaveLength(1);
    expect(e[0][0]).toBe(50);
    expect(e[0][1]).toBe(20);
  });
});
