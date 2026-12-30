import { useEffect, useRef } from "react";
import { stepLanders, type LanderState } from "./landing";
import { snowTargets } from "./snowTargets";
import { startFrameLoop } from "./frameLoop";

/** Flakes per second that may settle on Türük or the URL bar (the trial's quiet rate). */
const RATE = 14;

/**
 * A sparse layer of flakes over the worker's snowfall; these can settle on the registered targets.
 * Takes no clicks; stops its frame loop when it goes away.
 */
export function WinterLanders() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    let dpr = 1;
    const fit = () => {
      dpr = window.devicePixelRatio || 1;
      c.width = Math.round(window.innerWidth * dpr);
      c.height = Math.round(window.innerHeight * dpr);
    };
    fit();
    window.addEventListener("resize", fit);
    const s: LanderState = { flakes: [], acc: 0 };
    let last = performance.now();
    const frame = (t: number) => {
      // Moved to a screen of another scale: no resize event comes, so check here.
      if ((window.devicePixelRatio || 1) !== dpr) fit();
      const w = window.innerWidth;
      const h = window.innerHeight;
      stepLanders(s, { dt: (t - last) / 1000, t, width: w, height: h, rate: RATE, targets: snowTargets() });
      last = t;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      for (const f of s.flakes) {
        const a = f.land > 0 ? 0.9 * Math.min(1, f.land / 0.6) : 0.9;
        g.fillStyle = `rgba(255,255,255,${a})`;
        g.beginPath();
        g.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        g.fill();
      }
    };
    const stop = startFrameLoop(frame);
    return () => {
      stop();
      window.removeEventListener("resize", fit);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      data-winter-landers
      aria-hidden="true"
      className="fixed inset-0 w-screen h-screen pointer-events-none z-[9998]"
    />
  );
}
