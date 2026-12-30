/**
 * The snow ridge on the URL bar's top edge, as a height per pixel column. Pure: no DOM, the random
 * source is passed in.
 */

export const RIDGE = { MAXH: 6.5, R: 8, BH: 22, TOP: 13, PAD: 4 } as const;

/** Total melt a keystroke asks for: more when the text grew than when it shrank. */
const MELT_GROW = 1.8;
const MELT_SHRINK = 0.8;
const MELT_RATE = 3.2;
const MELT_SIGMA = 12;
const START = 3;

export interface Ridge {
  width: number;
  h: Float32Array;
  melts: Array<{ cx: number; left: number }>;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** How far the bar's rounded corner drops the edge at column x. */
export function edgeY(width: number, x: number): number {
  const d = Math.min(x, width - 1 - x);
  const { R } = RIDGE;
  return d >= R ? 0 : R - Math.sqrt(R * R - (R - d) * (R - d));
}

/** How much snow column x may carry, 0 at the corners to 1 a little inside. */
export function edgeK(width: number, x: number): number {
  const d = Math.min(x, width - 1 - x);
  return clamp((d - 2) / 14, 0, 1);
}

export function createRidge(width: number, rand: () => number = Math.random): Ridge {
  const w = Math.max(1, Math.round(width));
  const h = new Float32Array(w);
  for (let x = 0; x < w; x++) h[x] = START * edgeK(w, x) * (0.8 + 0.4 * rand());
  return { width: w, h, melts: [] };
}

/** A gaussian bump: amp > 0 adds snow (slower as it nears the cap), amp < 0 melts (not below 0). */
export function addBump(r: Ridge, cx: number, amp: number, sig: number): void {
  const { MAXH } = RIDGE;
  const a = Math.max(0, Math.floor(cx - sig * 3));
  const b = Math.min(r.width - 1, Math.ceil(cx + sig * 3));
  for (let x = a; x <= b; x++) {
    const k = Math.exp(-((x - cx) ** 2) / (2 * sig * sig));
    r.h[x] = amp > 0
      ? Math.min(MAXH * edgeK(r.width, x), r.h[x] + amp * k * (1 - r.h[x] / MAXH))
      : Math.max(0, r.h[x] + amp * k);
  }
}

export function queueMelt(r: Ridge, cx: number, grew: boolean): void {
  r.melts.push({ cx, left: grew ? MELT_GROW : MELT_SHRINK });
}

/** Runs the queued melts for dt seconds: each sinks slowly instead of vanishing at once. */
export function meltStep(r: Ridge, dt: number): void {
  for (const m of r.melts) {
    const step = Math.min(m.left, dt * MELT_RATE);
    addBump(r, m.cx, -step, MELT_SIGMA);
    m.left -= step;
  }
  r.melts = r.melts.filter(m => m.left > 0);
}

/** The heights averaged over ±3 px, what is drawn; into `into` when it has the right length. */
export function smoothed(r: Ridge, into?: Float32Array): Float32Array {
  const out = into && into.length === r.width ? into : new Float32Array(r.width);
  for (let x = 0; x < r.width; x++) {
    let s = 0;
    let n = 0;
    for (let k = -3; k <= 3; k++) {
      const j = x + k;
      if (j >= 0 && j < r.width) {
        s += r.h[j];
        n++;
      }
    }
    out[x] = s / n;
  }
  return out;
}

/** The same profile at a new width (linear resampling), capped for the new corners. */
export function resizeRidge(r: Ridge, width: number): Ridge {
  const w = Math.max(1, Math.round(width));
  const h = new Float32Array(w);
  const scale = r.width > 1 && w > 1 ? (r.width - 1) / (w - 1) : 0;
  for (let x = 0; x < w; x++) {
    const p = x * scale;
    const i = Math.floor(p);
    const f = p - i;
    const v = r.h[i] * (1 - f) + (r.h[Math.min(r.width - 1, i + 1)] ?? 0) * f;
    h[x] = Math.min(RIDGE.MAXH * edgeK(w, x), v);
  }
  const k = r.width > 0 ? w / r.width : 1;
  return { width: w, h, melts: r.melts.map(m => ({ cx: m.cx * k, left: m.left })) };
}

/** The caret's visible x inside the bar, kept within the text field. */
export function caretOffset(o: { textWidth: number; scrollLeft: number; inputLeft: number; inputWidth: number; barLeft: number }): number {
  return o.inputLeft + clamp(o.textWidth - o.scrollLeft, 0, o.inputWidth) - o.barLeft;
}
