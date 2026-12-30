/**
 * A download card that finishes in front of you: a glint runs along the
 * bar once, the card's edge warms a moment, a few sparks pop from the bar's right end — in the day's
 * tone. Each piece plays once each time `run` grows; none takes a click; all gone within 3 s.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { SparkTone } from "../../features/decor/dayDecor";
import { drawStar } from "./burstPlan";
import { doneSparkAlpha, doneTone, seedDoneSparks, SPARK_H, SPARK_W, stepDoneSpark } from "./doneSpark";

/** The bar has reached 100% (its own spring) by then. */
const GLINT_AT = 380;
const GLINT_END = 1180;
const EDGE_FADE_AT = 1080;
const EDGE_END = 2500;
const SPARKS_AT = 760;
/** The sparks' canvas goes by then even when frames stop (a hidden window does not draw). */
const SPARKS_FOR = 2000;
/** A playlist finishing in one second still draws at most this many canvases. */
const MAX_LIVE = 4;

let live = 0;
export function liveSparkCount(): number {
  return live;
}

interface Props {
  run: number;
  tone: SparkTone;
}

/** Inside the bar's track (which clips it): one light strip from left to right. */
export function BarGlint({ run, tone }: Props) {
  const [phase, setPhase] = useState<"off" | "ready" | "go">("off");

  useEffect(() => {
    if (run <= 0) return;
    setPhase("ready");
    const timers = [setTimeout(() => setPhase("go"), GLINT_AT), setTimeout(() => setPhase("off"), GLINT_END)];
    return () => timers.forEach(clearTimeout);
  }, [run]);

  if (phase === "off") return null;
  const { glint } = doneTone(tone);
  return (
    <div data-bar-glint aria-hidden="true" className="absolute inset-0 overflow-hidden pointer-events-none">
      <div
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          width: "30%",
          left: phase === "go" ? "100%" : "-30%",
          background: `linear-gradient(90deg, transparent, rgba(${glint},.9), transparent)`,
          mixBlendMode: "screen",
          transition: phase === "go" ? "left .7s cubic-bezier(.4,0,.2,1)" : "none"
        }}
      />
    </div>
  );
}

/** Inside the card (which is `relative`): its edge lights in the tone, then fades back. */
export function CardEdgeGlow({ run, tone }: Props) {
  const [phase, setPhase] = useState<"off" | "pre" | "in" | "out">("off");

  useEffect(() => {
    if (run <= 0) return;
    setPhase("pre");
    const timers = [
      setTimeout(() => setPhase("in"), GLINT_AT),
      setTimeout(() => setPhase("out"), EDGE_FADE_AT),
      setTimeout(() => setPhase("off"), EDGE_END)
    ];
    return () => timers.forEach(clearTimeout);
  }, [run]);

  if (phase === "off") return null;
  const { edge } = doneTone(tone);
  return (
    <div
      data-card-glow
      aria-hidden="true"
      className="rounded-xl"
      style={{
        position: "absolute",
        inset: -1,
        pointerEvents: "none",
        border: `1px solid rgba(${edge},.6)`,
        boxShadow: `0 0 18px rgba(${edge},.24)`,
        opacity: phase === "in" ? 1 : 0,
        transition: phase === "out" ? "opacity 1.4s ease" : "opacity .5s ease"
      }}
    />
  );
}

/** From the anchor's (the bar track's) right end: a few small sparks on a canvas on the body. */
export function DoneSparks({ run, tone, anchorRef }: Props & { anchorRef: RefObject<HTMLElement | null> }) {
  const [shot, setShot] = useState<{ left: number; top: number; tone: SparkTone } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (run <= 0) return;
    let holding = false;
    const release = () => {
      if (holding) live--;
      holding = false;
    };
    const timers = [
      setTimeout(() => {
        const el = anchorRef.current;
        if (!el || doneTone(tone).n === 0 || live >= MAX_LIVE) return;
        const r = el.getBoundingClientRect();
        // Scrolled out of the window: nobody sees it, so it does not take one of the four.
        if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return;
        live++;
        holding = true;
        setShot({ left: r.right - 2 - SPARK_W / 2, top: r.top + r.height / 2 - SPARK_H / 2, tone });
        timers.push(
          setTimeout(() => {
            release();
            setShot(null);
          }, SPARKS_FOR)
        );
      }, SPARKS_AT)
    ];
    return () => {
      timers.forEach(clearTimeout);
      release();
      setShot(null);
    };
    // The tone is read once, when the card finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, anchorRef]);

  useEffect(() => {
    if (!shot) return;
    const c = canvasRef.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(SPARK_W * dpr);
    c.height = Math.round(SPARK_H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sparks = seedDoneSparks(doneTone(shot.tone));
    const t0 = performance.now();
    let last = t0;
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(40, now - last) / 16.7;
      last = now;
      const age = now - t0;
      g.clearRect(0, 0, SPARK_W, SPARK_H);
      let alive = 0;
      for (const p of sparks) {
        if (age > p.life) continue;
        alive++;
        stepDoneSpark(p, dt);
        g.fillStyle = `rgba(${p.col},${doneSparkAlpha(p, age).toFixed(3)})`;
        if (p.star) drawStar(g, p.x, p.y, p.s);
        else {
          g.beginPath();
          g.arc(p.x, p.y, p.s * 0.6, 0, Math.PI * 2);
          g.fill();
        }
      }
      if (alive) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [shot]);

  if (!shot) return null;
  return createPortal(
    <canvas
      ref={canvasRef}
      data-done-sparks
      aria-hidden="true"
      style={{
        position: "fixed",
        left: shot.left,
        top: shot.top,
        width: SPARK_W,
        height: SPARK_H,
        pointerEvents: "none",
        zIndex: 7,
        mixBlendMode: "screen"
      }}
    />,
    document.body
  );
}
