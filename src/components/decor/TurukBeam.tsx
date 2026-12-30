import { useEffect, useRef, useState } from "react";
import { beamMaskAlpha } from "./beamMask";

const PEAK = 0.6;
const WIDTH = 0.08;
const ANGLE = 18;
const STOPS: Array<[number, number]> = [[0, 0], [0.25, 0.1], [0.4, 0.55], [0.5, 1], [0.6, 0.55], [0.75, 0.1], [1, 0]];

/** Masks per image and pixel width: built once, the image does not change while the app runs. */
const masks = new Map<string, HTMLCanvasElement>();

function maskFor(img: HTMLImageElement, w: number, h: number): HTMLCanvasElement | null {
  const key = `${img.currentSrc || img.src}|${w}x${h}`;
  const hit = masks.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(img, 0, 0, w, h);
  let pixels: Uint8ClampedArray;
  try {
    pixels = g.getImageData(0, 0, w, h).data;
  } catch {
    // An image the canvas may not read back (another origin): no beam rather than an error screen.
    return null;
  }
  const alpha = beamMaskAlpha(pixels, w, h);
  const out = g.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = 255;
    out.data[i * 4 + 3] = alpha[i];
  }
  g.putImageData(out, 0, 0);
  masks.set(key, c);
  return c;
}

/**
 * A soft band of light that slides over Türük once each time `run` grows. Sits over the image
 * (the parent must be `relative`), takes no clicks; when it ends or goes away it leaves nothing.
 */
export function TurukBeam({ img, durationMs, run }: { img: HTMLImageElement | null; durationMs: number; run: number }) {
  const [active, setActive] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (run > 0) setActive(run);
  }, [run]);

  useEffect(() => {
    if (!active || !img) return;
    let raf = 0;
    let cancelled = false;
    let end: ReturnType<typeof setTimeout> | undefined;

    const start = () => {
      if (cancelled) return;
      // Ends on time even when frames stop (a hidden window does not draw), counted from the load.
      end = setTimeout(() => setActive(0), durationMs);
      const c = canvasRef.current;
      if (!c) return;
      const r = img.getBoundingClientRect();
      const W = Math.round(r.width) || img.width;
      const H = Math.round(r.height) || img.height;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
      const g = c.getContext("2d");
      if (!g || !W || !H) return;
      const mask = maskFor(img, c.width, c.height);
      if (!mask) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const tilt = Math.tan((ANGLE * Math.PI) / 180) * H;
      const t0 = performance.now();
      const frame = (now: number) => {
        if (cancelled) return;
        const k = Math.min(1, (now - t0) / durationMs);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        const cx = -0.25 * W + e * 1.5 * W;
        const bw = WIDTH * W;
        g.globalCompositeOperation = "source-over";
        g.clearRect(0, 0, W, H);
        const gr = g.createLinearGradient(cx - bw * 2 - tilt / 2, 0, cx + bw * 2 + tilt / 2, 0);
        const a = PEAK * (0.35 + 0.65 * Math.sin(Math.PI * k));
        for (const [p, v] of STOPS) gr.addColorStop(p, `rgba(255,236,205,${(v * a).toFixed(3)})`);
        g.save();
        g.transform(1, 0, -tilt / H, 1, tilt / 2, 0);
        g.fillStyle = gr;
        g.fillRect(-W, 0, W * 3, H);
        g.restore();
        g.globalCompositeOperation = "destination-in";
        g.drawImage(mask, 0, 0, W, H);
        if (k < 1) raf = requestAnimationFrame(frame);
        else g.clearRect(0, 0, W, H);
      };
      raf = requestAnimationFrame(frame);
    };

    if (img.complete) start();
    else img.addEventListener("load", start, { once: true });

    return () => {
      cancelled = true;
      clearTimeout(end);
      cancelAnimationFrame(raf);
      img.removeEventListener("load", start);
      const c = canvasRef.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    };
  }, [active, img, durationMs]);

  if (!active) return null;
  return (
    <canvas
      ref={canvasRef}
      data-turuk-beam
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none"
      style={{ mixBlendMode: "screen" }}
    />
  );
}
