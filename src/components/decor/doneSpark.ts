/**
 * A finished download's sparkle: the colours for each day's tone and the
 * small sparks that pop from the bar's right end. Pure numbers; CardFinish draws.
 */
import type { SparkTone } from "../../features/decor/dayDecor";

/** Colours as "r,g,b"; n sparks (0: glint and edge only). */
export interface DoneTone {
  glint: string;
  edge: string;
  cols: string[];
  n: number;
}

const TONES: Record<SparkTone, DoneTone> = {
  firuze: { glint: "255,255,255", edge: "54,198,211", cols: ["127,221,230", "255,255,255"], n: 16 },
  gold: { glint: "255,236,200", edge: "224,184,90", cols: ["224,184,90", "246,228,182"], n: 16 },
  // The top line's red (#e30a17) and white.
  redWhite: { glint: "255,255,255", edge: "227,10,23", cols: ["227,10,23", "255,255,255"], n: 16 },
  plain: { glint: "255,255,255", edge: "54,198,211", cols: [], n: 0 }
};

export function doneTone(tone: SparkTone): DoneTone {
  return TONES[tone];
}

/** The sparks' canvas, in CSS px, centred on the bar's right end. */
export const SPARK_W = 160;
export const SPARK_H = 120;

export interface DoneSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  s: number;
  star: boolean;
  col: string;
  life: number;
}

/** t.n sparks from the canvas middle, mostly upward (a 270° fan around straight up). */
export function seedDoneSparks(t: DoneTone, rand: () => number = Math.random): DoneSpark[] {
  return Array.from({ length: t.n }, (_, i) => {
    const a = -Math.PI / 2 + (rand() - 0.5) * Math.PI * 1.5;
    const sp = 1.1 + rand() * 1.9;
    return {
      x: SPARK_W / 2,
      y: SPARK_H / 2,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      s: 0.8 + rand() * 1.5,
      star: i % 4 === 0,
      col: t.cols[i % t.cols.length],
      life: 650 + rand() * 450
    };
  });
}

/** One frame; dt in 60 fps frames (the caller caps it at 40 ms). */
export function stepDoneSpark(p: DoneSpark, dt: number): void {
  p.vx *= 0.94;
  p.vy = p.vy * 0.94 + 0.05;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
}

export function doneSparkAlpha(p: DoneSpark, age: number): number {
  if (age >= p.life) return 0;
  return 1 - age / p.life;
}
