import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDayDecor } from "../../../features/decor/useDayDecor";
import { RIDGE, addBump, caretOffset, createRidge, edgeY, meltStep, queueMelt, resizeRidge, smoothed, type Ridge } from "./ridge";
import { drawRidge, type Drop, type Glint } from "./ridgeDraw";
import { addSnowTarget, showsAt } from "./snowTargets";
import { useDpr } from "./useDpr";
import { startFrameLoop } from "./frameLoop";

const { BH, TOP, PAD } = RIDGE;
const LAND_CHANCE = 0.42;
const LAND_AMP = 0.55;
const LAND_SIGMA = 3.5;
const DROP_CHANCE = 0.18;
const DROP_MIN_H = 1.8;
const GLINTS = 46;

/** left/top: on screen (where flakes and the caret are); ox/oy: inside the bar's parent (where the canvas sits). */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  ox: number;
  oy: number;
}

const sameBox = (a: Box | null, b: Box) =>
  !!a && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.ox === b.ox && a.oy === b.oy;

/**
 * Winter snow on the URL bar's top edge. Snow that lands there thickens it; typing melts it softly
 * above the caret, unless the setting says it stays still (`decor.urlSnow`). A canvas
 * beside the bar in its own (positioned) parent, so the header menus and the modals cover it as they
 * cover the bar; it takes no clicks. Without motion it is drawn once, still.
 */
export function UrlSnowRidge({ bar, input }: { bar: HTMLElement | null; input: HTMLInputElement | null }) {
  const decor = useDayDecor();
  const on = !!decor?.urlSnow && !!bar;
  const melt = decor?.urlSnow === "melt";
  const motion = !!decor?.motion;
  const dpr = useDpr();
  const [box, setBox] = useState<Box | null>(null);
  const boxRef = useRef<Box | null>(null);
  const ridgeRef = useRef<Ridge | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Follow the bar: its size (window resized, maximised) and its place (scroll).
  useLayoutEffect(() => {
    if (!on || !bar) return;
    const measure = () => {
      const r = bar.getBoundingClientRect();
      const next = { left: r.left, top: r.top, width: Math.round(r.width), height: Math.round(r.height), ox: bar.offsetLeft, oy: bar.offsetTop };
      if (sameBox(boxRef.current, next)) return;
      boxRef.current = next;
      const ridge = ridgeRef.current;
      ridgeRef.current = !ridge ? createRidge(next.width) : ridge.width === next.width ? ridge : resizeRidge(ridge, next.width);
      setBox(next);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(bar);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [on, bar]);

  // Still (reduce motion): drawn once for each size.
  useEffect(() => {
    const c = canvasRef.current;
    if (!on || !box || !c || motion) return;
    const g = c.getContext("2d");
    const W = box.width + PAD * 2;
    const H = TOP + box.height;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const r = ridgeRef.current;
    if (g && r) drawRidge(g, { ridge: r, sm: smoothed(r), W, H, dpr, t: 0, glints: null, drops: [] });
  }, [on, box, motion, dpr]);

  // With motion: one loop for as long as it snows; a resize or a move only resizes the canvas, so
  // the glints keep their places and the drops in flight go on.
  const ready = !!box;
  useEffect(() => {
    const c = canvasRef.current;
    if (!on || !bar || !ready || !c || !motion) return;
    const g = c.getContext("2d");
    let W = 0;
    let H = 0;
    const fit = () => {
      const b = boxRef.current;
      if (!b) return;
      const w = b.width + PAD * 2;
      const h = TOP + b.height;
      if (w === W && h === H) return;
      W = w;
      H = h;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    };
    fit();
    const glints: Glint[] = Array.from({ length: GLINTS }, () => ({ x: Math.random(), p: Math.random() * 7, s: 0.8 + Math.random() * 1.6 }));
    const drops: Drop[] = [];
    let sm: Float32Array = new Float32Array(0);

    const off = addSnowTarget({
      rect: () => {
        const b = boxRef.current;
        return b ? { left: b.left, top: b.top, width: b.width } : null;
      },
      surfaceY: x => {
        const r = ridgeRef.current;
        if (!r) return null;
        const i = Math.min(r.width - 1, Math.max(0, x | 0));
        return edgeY(r.width, i) - r.h[i];
      },
      chance: LAND_CHANCE,
      landFade: 0.7,
      land: x => {
        const r = ridgeRef.current;
        if (r) addBump(r, x, LAND_AMP, LAND_SIGMA);
      },
      // Asked just inside the bar's edge at that column (the snow itself sits above it).
      open: x => {
        const b = boxRef.current;
        return !b || showsAt(bar, b.left + x, b.top + edgeY(b.width, Math.max(0, Math.min(b.width - 1, x | 0))) + 3);
      }
    });

    const measureCtx = document.createElement("canvas").getContext("2d");
    // The length just before each edit: the app can change the text without an input event (the
    // clear button, a pasted address), so it is read again when the next edit begins.
    let lastLen = input?.value.length ?? 0;
    const onBeforeInput = () => {
      if (input) lastLen = input.value.length;
    };
    const onInput = () => {
      const r = ridgeRef.current;
      const b = boxRef.current;
      if (!input || !r || !b) return;
      const grew = input.value.length >= lastLen;
      lastLen = input.value.length;
      let textWidth = 0;
      if (measureCtx) {
        measureCtx.font = getComputedStyle(input).font;
        textWidth = measureCtx.measureText(input.value.slice(0, input.selectionStart ?? input.value.length)).width;
      }
      const ir = input.getBoundingClientRect();
      const cx = caretOffset({ textWidth, scrollLeft: input.scrollLeft, inputLeft: ir.left, inputWidth: ir.width, barLeft: b.left });
      queueMelt(r, cx, grew);
      const hx = Math.max(0, Math.min(r.width - 1, cx | 0));
      if (grew && r.h[hx] > DROP_MIN_H && Math.random() < DROP_CHANCE) {
        drops.push({ x: PAD + cx + (Math.random() - 0.5) * 14, y: TOP + 0.5, vy: 0, hang: 0.15 + Math.random() * 0.35, life: 1 });
      }
    };
    // "Stays still": a melt typing already started stops where it is.
    if (!melt && ridgeRef.current) ridgeRef.current.melts = [];
    if (melt && input) {
      input.addEventListener("beforeinput", onBeforeInput);
      input.addEventListener("input", onInput);
    }

    let last = performance.now();
    const frame = (t: number) => {
      const dt = Math.min(0.033, Math.max(0, (t - last) / 1000));
      last = t;
      const r = ridgeRef.current;
      if (r) meltStep(r, dt);
      for (const d of drops) {
        if (d.hang > 0) d.hang -= dt;
        else {
          d.vy += 700 * dt;
          d.y += d.vy * dt;
          d.life -= dt * 1.6;
        }
      }
      for (let i = drops.length - 1; i >= 0; i--) if (drops[i].life <= 0 || drops[i].y > H - 4) drops.splice(i, 1);
      fit();
      if (g && r) {
        sm = smoothed(r, sm);
        drawRidge(g, { ridge: r, sm, W, H, dpr, t, glints, drops });
      }
    };
    const stop = startFrameLoop(frame);
    return () => {
      off();
      stop();
      input?.removeEventListener("beforeinput", onBeforeInput);
      input?.removeEventListener("input", onInput);
    };
  }, [on, bar, input, ready, motion, melt, dpr]);

  if (!on || !box) return null;
  return (
    <canvas
      ref={canvasRef}
      data-url-snow
      aria-hidden="true"
      className="absolute pointer-events-none"
      style={{ left: box.ox - PAD, top: box.oy - TOP, width: box.width + PAD * 2, height: Math.max(BH, TOP + box.height) }}
    />
  );
}
