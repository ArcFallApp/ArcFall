/**
 * The New Year's burst from Türük: gold sparks seeded on the stone's
 * own pixels fly out from its middle, slow, fall a little and twinkle out. Pure numbers; NewYearBurst draws.
 */

export interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  s: number;
  star: boolean;
  life: number;
  delay: number;
  tw: number;
  col: [number, number, number];
}

const MAX = 160;
const TRIES = 6000;
const GOLD: [number, number, number] = [224, 184, 90];
const PALE: [number, number, number] = [246, 228, 182];

/** Up to 160 sparks on the stone (opaque, reddish pixels), in window coordinates. */
export function seedSparks(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  rect: { left: number; top: number },
  rand: () => number = Math.random
): Spark[] {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < TRIES && pts.length < MAX; i++) {
    const x = (rand() * w) | 0;
    const y = (rand() * h) | 0;
    const k = (y * w + x) * 4;
    if (pixels[k + 3] > 140 && pixels[k] > 60) pts.push([rect.left + x, rect.top + y]);
  }
  const cx = rect.left + w / 2;
  const cy = rect.top + h / 2;
  return pts.map(([x, y]) => {
    const a = Math.atan2(y - cy, x - cx);
    const sp = 0.35 + rand() * 1.1;
    return {
      x,
      y,
      vx: Math.cos(a) * sp * 1.4,
      vy: Math.sin(a) * sp * 0.6 - 0.5 - rand() * 1.2,
      s: 1.2 + rand() * 2.8,
      star: rand() < 0.35,
      life: 1800 + rand() * 1600,
      delay: rand() * 450,
      tw: rand() * 6,
      col: rand() < 0.6 ? GOLD : PALE
    };
  });
}

/** One frame; dt in 60 fps frames (the caller caps it at 40 ms). */
export function stepSpark(p: Spark, dt: number): void {
  p.vx *= 0.985;
  p.vy = p.vy * 0.985 + 0.012;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
}

/** age: ms since the spark's own start (after its delay). */
export function sparkAlpha(p: Spark, age: number): number {
  if (age <= 0 || age >= p.life) return 0;
  return Math.min(1, age / 180) * (1 - age / p.life) * (0.65 + 0.35 * Math.sin(age / 90 + p.tw));
}

/** A soft four-pointed star, points 2s from its middle (the burst's and a finished card's). */
export function drawStar(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  g.beginPath();
  g.moveTo(x, y - s * 2);
  g.quadraticCurveTo(x, y, x + s * 2, y);
  g.quadraticCurveTo(x, y, x, y + s * 2);
  g.quadraticCurveTo(x, y, x - s * 2, y);
  g.quadraticCurveTo(x, y, x, y - s * 2);
  g.fill();
}
