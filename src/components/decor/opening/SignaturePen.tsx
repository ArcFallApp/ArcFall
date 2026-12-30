import { useEffect, useRef, useState } from "react";
import penJson from "../../../../assets/decor/ataturk-imza-pen.json";
// Public domain (assets/decor/KAYNAK.txt).
import sigUrl from "../../../../assets/decor/ataturk-imza.svg?url";
import { penTimeline, prepareStrokes, reachedIndex, type PenData } from "./penPlan";
import { OPENING_INK } from "./Typewriter";

const PEN = penJson as PenData;
const STROKES = prepareStrokes(PEN);
const TIMELINE = penTimeline(STROKES);
const PAD = 10;
const SETTLE_MS = 400;
// Whole milliseconds, so the end is the same in every timer.
const END_MS = Math.ceil(TIMELINE.total);

/** Height of the signature drawn `width` wide. */
export const signatureHeight = (width: number) => (PEN.h * width) / PEN.w;

/**
 * The signature's own ink shows only where the pen has passed: the brush paints a mask, the ink
 * (the SVG tinted ivory) is clipped by it, so thick and thin parts stay as signed. At the end the
 * whole signature settles in over 400 ms (the thin edges the brush missed), then onDone.
 */
export function SignaturePen({ width, onDone }: { width: number; onDone: () => void }) {
  const penRef = useRef<HTMLCanvasElement>(null);
  const fullRef = useRef<HTMLCanvasElement>(null);
  const [settled, setSettled] = useState(false);
  const height = signatureHeight(width);
  const cssW = width + PAD * 2;
  const cssH = height + PAD * 2;

  useEffect(() => {
    let raf = 0;
    let alive = true;
    const timers = [
      setTimeout(() => setSettled(true), END_MS),
      setTimeout(() => onDone(), END_MS + SETTLE_MS)
    ];
    const cv = penRef.current;
    const full = fullRef.current;
    const g = cv?.getContext("2d") ?? null;
    if (cv && full && g) {
      const dpr = window.devicePixelRatio || 1;
      for (const c of [cv, full]) {
        c.width = Math.round(cssW * dpr);
        c.height = Math.round(cssH * dpr);
      }
      const ink = document.createElement("canvas");
      ink.width = cv.width;
      ink.height = cv.height;
      const mask = document.createElement("canvas");
      mask.width = cv.width;
      mask.height = cv.height;
      const ig = ink.getContext("2d");
      const mg = mask.getContext("2d");
      const fg = full.getContext("2d");
      const sc = width / PEN.w;
      const done = STROKES.map(() => -1);
      const t0 = performance.now();
      const img = new Image();
      img.onload = () => {
        if (!alive || !ig || !mg) return;
        ig.drawImage(img, PAD * dpr, PAD * dpr, width * dpr, height * dpr);
        ig.globalCompositeOperation = "source-in";
        ig.fillStyle = OPENING_INK;
        ig.fillRect(0, 0, ink.width, ink.height);
        fg?.drawImage(ink, 0, 0);
        mg.setTransform(dpr * sc, 0, 0, dpr * sc, PAD * dpr, PAD * dpr);
        mg.lineCap = "round";
        mg.lineJoin = "round";
        mg.strokeStyle = "#000";
        mg.fillStyle = "#000";
        const frame = (now: number) => {
          if (!alive) return;
          const el = now - t0;
          STROKES.forEach((s, k) => {
            const to = reachedIndex(s, TIMELINE.plan[k], el);
            if (to < 0) return;
            if (done[k] < 0) {
              const p0 = s.p[0];
              mg.beginPath();
              mg.arc(p0[0], p0[1], p0[2] + 1.1, 0, Math.PI * 2);
              mg.fill();
              done[k] = 0;
            }
            for (let i = done[k]; i < to; i++) {
              const p0 = s.p[i];
              const p1 = s.p[i + 1];
              mg.lineWidth = p0[2] + p1[2] + 2.2;
              mg.beginPath();
              mg.moveTo(p0[0], p0[1]);
              mg.lineTo(p1[0], p1[1]);
              mg.stroke();
            }
            done[k] = Math.max(done[k], to);
          });
          g.globalCompositeOperation = "source-over";
          g.clearRect(0, 0, cv.width, cv.height);
          g.drawImage(mask, 0, 0);
          g.globalCompositeOperation = "source-in";
          g.drawImage(ink, 0, 0);
          g.globalCompositeOperation = "source-over";
          if (el < TIMELINE.total) raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
      };
      img.src = sigUrl;
    }
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
    };
    // onDone is read once per run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width]);

  const style = { position: "absolute" as const, left: 0, top: 0, width: cssW, height: cssH };
  return (
    <div aria-hidden="true" className="relative" style={{ width: cssW, height: cssH, margin: -PAD, pointerEvents: "none" }}>
      <canvas ref={penRef} style={style} />
      <canvas ref={fullRef} style={{ ...style, opacity: settled ? 1 : 0, transition: `opacity ${SETTLE_MS}ms ease-in-out` }} />
    </div>
  );
}
