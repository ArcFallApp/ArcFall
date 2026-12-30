import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { drawStar, seedSparks, sparkAlpha, stepSpark, type Spark } from "./burstPlan";

/** Everything is gone by then, even when frames stop (a hidden window does not draw). */
const END_MS = 4000;
const GLOW_FADE_AT = 650;
const GLOW_END = 2400;

interface Shot {
  run: number;
  rect: { left: number; top: number; width: number; height: number };
  mask: string;
}

function sparksFor(img: HTMLImageElement, w: number, h: number, rect: { left: number; top: number }): Spark[] {
  if (!w || !h) return [];
  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const o = off.getContext("2d", { willReadFrequently: true });
  if (!o) return [];
  try {
    o.drawImage(img, 0, 0, w, h);
    return seedSparks(o.getImageData(0, 0, w, h).data, w, h, rect);
  } catch {
    return []; // an image the canvas may not read back: the glow alone
  }
}

/**
 * New Year's midnight: gold sparks fly off Türük and the stone glows a moment, once each time `run`
 * grows. On the body, over everything, never takes a click; gone within four seconds.
 */
export function NewYearBurst({ img, run }: { img: HTMLImageElement | null; run: number }) {
  const [shot, setShot] = useState<Shot | null>(null);
  const [glow, setGlow] = useState<"off" | "in" | "out" | "gone">("off");
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (run <= 0 || !img) return;
    const r = img.getBoundingClientRect();
    setShot({
      run,
      rect: { left: r.left, top: r.top, width: Math.round(r.width), height: Math.round(r.height) },
      mask: img.currentSrc || img.src
    });
    setGlow("off");
  }, [run, img]);

  useEffect(() => {
    if (!shot || !img) return;
    let raf = 0;
    const timers = [
      setTimeout(() => setGlow("out"), GLOW_FADE_AT),
      setTimeout(() => setGlow("gone"), GLOW_END),
      setTimeout(() => setShot(null), END_MS)
    ];
    raf = requestAnimationFrame(() => setGlow("in"));

    const c = canvasRef.current;
    const g = c?.getContext("2d");
    if (c && g) {
      const W = window.innerWidth;
      const H = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sparks = sparksFor(img, shot.rect.width, shot.rect.height, shot.rect);
      const t0 = performance.now();
      let last = t0;
      const frame = (now: number) => {
        const dt = Math.min(40, now - last) / 16.7;
        last = now;
        g.clearRect(0, 0, W, H);
        let alive = 0;
        for (const p of sparks) {
          const age = now - t0 - p.delay;
          if (age < 0) {
            alive++;
            continue;
          }
          if (age > p.life) continue;
          alive++;
          stepSpark(p, dt);
          g.fillStyle = `rgba(${p.col.join(",")},${sparkAlpha(p, age).toFixed(3)})`;
          if (p.star) drawStar(g, p.x, p.y, p.s * 0.9);
          else {
            g.beginPath();
            g.arc(p.x, p.y, p.s * 0.55, 0, Math.PI * 2);
            g.fill();
          }
        }
        if (alive) raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    }
    return () => {
      timers.forEach(clearTimeout);
      cancelAnimationFrame(raf);
    };
  }, [shot, img]);

  if (!shot) return null;
  const { rect } = shot;
  const mask = `url("${shot.mask}")`;
  return createPortal(
    <div data-newyear-burst aria-hidden="true" style={{ pointerEvents: "none" }}>
      {glow !== "gone" && (
        <div
          style={{
            position: "fixed",
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            pointerEvents: "none",
            zIndex: 7,
            mixBlendMode: "screen",
            WebkitMaskImage: mask,
            maskImage: mask,
            WebkitMaskSize: "100% 100%",
            maskSize: "100% 100%",
            background: "radial-gradient(ellipse at 50% 50%, rgba(255,214,130,.55), rgba(255,190,90,.12) 60%, transparent 80%)",
            opacity: glow === "in" ? 1 : 0,
            transition: glow === "out" ? "opacity 1.6s ease" : "opacity .5s ease"
          }}
        />
      )}
      <canvas
        ref={canvasRef}
        className="fixed inset-0 z-[9] pointer-events-none"
        style={{ width: "100vw", height: "100vh", mixBlendMode: "screen" }}
      />
    </div>,
    document.body
  );
}
