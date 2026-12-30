import { RIDGE, edgeY, type Ridge } from "./ridge";

const { MAXH, TOP, PAD } = RIDGE;
const GLINT_MIN_H = 2.2;

/** A sparkle on the snow: x as a share of the bar's width, so it keeps its place when the bar resizes. */
export interface Glint {
  x: number;
  p: number;
  s: number;
}
/** A melt drop, in canvas coordinates. */
export interface Drop {
  x: number;
  y: number;
  vy: number;
  hang: number;
  life: number;
}

/**
 * One frame of the URL bar's snow: the ridge (`sm`, its smoothed heights), its shadow, the glints
 * (null: still, none) and the melt drops. W/H: the canvas size in CSS px; dpr: the screen's scale.
 */
export function drawRidge(
  g: CanvasRenderingContext2D,
  o: { ridge: Ridge; sm: Float32Array; W: number; H: number; dpr: number; t: number; glints: readonly Glint[] | null; drops: readonly Drop[] }
): void {
  const { sm } = o;
  const bw = o.ridge.width;
  g.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
  g.clearRect(0, 0, o.W, o.H);
  const top = (x: number) => TOP + edgeY(bw, x) - sm[x];
  const bot = (x: number) => TOP + edgeY(bw, x) + 1.3 * Math.min(1, sm[x] / 1.2);
  const path = (dy: number) => {
    g.beginPath();
    g.moveTo(PAD, bot(0) + dy);
    for (let x = 0; x < bw; x += 2) g.lineTo(PAD + x, top(x) + dy);
    for (let x = bw - 1; x >= 0; x -= 2) g.lineTo(PAD + x, bot(x) + dy);
    g.closePath();
  };
  path(1.4);
  g.fillStyle = "rgba(120,160,200,0.22)";
  g.fill();
  path(0);
  const grad = g.createLinearGradient(0, TOP - MAXH, 0, TOP + 1.5);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.6, "#f1f6fb");
  grad.addColorStop(1, "#c9d8e8");
  g.fillStyle = grad;
  g.fill();
  if (o.glints) {
    for (const q of o.glints) {
      const x = Math.min(bw - 1, (q.x * bw) | 0);
      if (sm[x] < GLINT_MIN_H) continue;
      const a = Math.max(0, Math.sin((o.t / 1000) * q.s + q.p)) ** 6;
      if (a < 0.05) continue;
      const y = top(x) + 1.2;
      g.fillStyle = `rgba(255,255,255,${a})`;
      g.fillRect(PAD + x - 1.5, y - 0.35, 3, 0.7);
      g.fillRect(PAD + x - 0.35, y - 1.5, 0.7, 3);
      g.fillStyle = `rgba(170,225,255,${a * 0.8})`;
      g.fillRect(PAD + x - 0.5, y - 0.5, 1, 1);
    }
  }
  for (const d of o.drops) {
    const a = Math.max(0, d.life) * 0.75;
    g.fillStyle = `rgba(190,225,255,${a})`;
    g.beginPath();
    g.ellipse(d.x, d.y, 1.2, d.hang > 0 ? 1.4 : 1.2 + Math.min(2.2, d.vy / 160), 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = `rgba(255,255,255,${a})`;
    g.fillRect(d.x - 0.6, d.y - 0.8, 0.6, 0.6);
  }
}
