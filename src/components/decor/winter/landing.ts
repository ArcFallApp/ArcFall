import type { SnowTarget } from "./snowTargets";

/**
 * A few flakes on the main thread that can settle on a target (the worker's snowfall cannot see the
 * page). Pure: the caller draws.
 */
export interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  ph: number;
  /** > 0: settled, seconds of fading left. */
  land: number;
  /** Targets this flake already reached (it gets one chance at each). */
  done: Set<SnowTarget>;
}

export interface LanderState {
  flakes: Flake[];
  acc: number;
  /** Where each target was this frame; kept between frames. */
  rects?: Array<ReturnType<SnowTarget["rect"]>>;
}

const MAX_DT = 0.033;
const MARGIN = 60;

export function stepLanders(
  s: LanderState,
  o: { dt: number; t: number; width: number; height: number; rate: number; targets: readonly SnowTarget[]; rand?: () => number }
): void {
  const rand = o.rand ?? Math.random;
  const dt = Math.min(MAX_DT, Math.max(0, o.dt));
  s.acc += o.rate * dt;
  while (s.acc >= 1) {
    s.acc--;
    s.flakes.push({
      x: MARGIN + rand() * Math.max(0, o.width - 2 * MARGIN),
      y: -4,
      r: 0.8 + rand() * 1.6,
      vy: 70 + rand() * 50,
      ph: rand() * 7,
      land: 0,
      done: new Set()
    });
  }
  const rects = (s.rects ??= []);
  rects.length = o.targets.length;
  for (let i = 0; i < o.targets.length; i++) rects[i] = o.targets[i].rect();
  for (const f of s.flakes) {
    if (f.land > 0) {
      f.land -= dt;
      if (f.land <= 0) f.land = -1;
      continue;
    }
    const py = f.y;
    f.y += f.vy * dt;
    f.x += Math.sin(o.t / 700 + f.ph) * 12 * dt + 8 * dt;
    for (let i = 0; i < o.targets.length; i++) {
      const t = o.targets[i];
      const r = rects[i];
      if (!r || f.done.has(t)) continue;
      const lx = f.x - r.left;
      if (lx < 0 || lx >= r.width) continue;
      const sy = t.surfaceY(lx);
      if (sy === null) continue;
      const wy = r.top + sy;
      if (py < wy && f.y >= wy) {
        f.done.add(t);
        if ((!t.open || t.open(lx, sy)) && rand() < t.chance) {
          f.y = wy;
          f.land = t.landFade;
          t.land(lx, sy);
          break;
        }
      }
    }
  }
  let n = 0;
  for (const f of s.flakes) if (f.land > 0 || (f.land === 0 && f.y < o.height + 5)) s.flakes[n++] = f;
  s.flakes.length = n;
}
