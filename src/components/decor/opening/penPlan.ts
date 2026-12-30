/**
 * The pen that writes Atatürk's signature: a round
 * brush runs along each stroke's centre line, drawn by hand in writing order. The pen slows in
 * tight turns and at a stroke's ends, and lifts between strokes.
 */
export interface PenData { w: number; h: number; strokes: Array<{ n: string; p: Array<[number, number, number]> | number[][] }> }
export type Point = [x: number, y: number, r: number];
export interface PreparedStroke { p: Point[]; t: number[]; T: number }

export const PEN_SPEED = 1.1;
export const PEN_LIFT_MS = 110;

export function prepareStrokes(pen: PenData): PreparedStroke[] {
  return pen.strokes.map(s => {
    const p = s.p as Point[];
    const t = [0];
    for (let i = 1; i < p.length; i++) {
      const d = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      let turn = 0;
      if (i > 1) {
        const a1 = Math.atan2(p[i - 1][1] - p[i - 2][1], p[i - 1][0] - p[i - 2][0]);
        const a2 = Math.atan2(p[i][1] - p[i - 1][1], p[i][0] - p[i - 1][0]);
        turn = Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1)));
      }
      const u = i / (p.length - 1);
      const endSlow = 1 + 0.9 * Math.exp(-u * 10) + 0.5 * Math.exp(-(1 - u) * 12);
      t.push(t[i - 1] + d * (1 + turn * 6) * endSlow);
    }
    return { p, t, T: t[t.length - 1] };
  });
}

/** Each stroke's start and end (ms); total = the end of the last stroke (no lift after it). */
export function penTimeline(strokes: PreparedStroke[], speed = PEN_SPEED, lift = PEN_LIFT_MS): {
  plan: Array<{ a: number; b: number }>;
  total: number;
} {
  let t = 0;
  const plan = strokes.map(s => {
    const a = t;
    const b = a + s.T / speed;
    t = b + lift;
    return { a, b };
  });
  return { plan, total: plan.length ? plan[plan.length - 1].b : 0 };
}

/** The last point of a stroke the pen has reached at `elapsed` ms; -1 before the stroke starts. */
export function reachedIndex(stroke: PreparedStroke, span: { a: number }, elapsed: number, speed = PEN_SPEED): number {
  if (elapsed < span.a) return -1;
  const reach = Math.min(stroke.T, (elapsed - span.a) * speed);
  let i = 0;
  while (i + 1 < stroke.t.length && stroke.t[i + 1] <= reach) i++;
  return i;
}
