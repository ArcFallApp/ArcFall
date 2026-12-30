import { useEffect, useRef } from "react";
import { useDayDecor } from "../../../features/decor/useDayDecor";
import { addSnowTarget, showsAt } from "./snowTargets";
import { surfaceAt } from "./turukSurface";
import { useDpr } from "./useDpr";
// The thick-snow render (Blender, assets/decor/KAYNAK.txt): shown only where snow has settled.
import turukSnowFull from "../../../../assets/decor/turuk-snow-full.webp";

/** Türük's drawn size in winter (the snow images are 720×341). */
export const TURUK_SNOW_W = 330;
export const TURUK_SNOW_H = 156;

const LAND_CHANCE = 0.85;
const SHAKE: Keyframe[] = [
  { transform: "none" },
  { transform: "translateX(-4px) rotate(-0.8deg)" },
  { transform: "translateX(4px) rotate(0.7deg)" },
  { transform: "translateX(-3px) rotate(-0.4deg)" },
  { transform: "translateX(2px)" },
  { transform: "none" }
];
const MAX_CHUNKS = 80;
const GRAVITY = 1500;

interface Chunk {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  delay: number;
}

/**
 * Winter snow on Türük, over the thin-cap image `box` holds: snow that lands on the stone's top
 * stays there and shows the thick render locally; a click shakes the stone, the extra snow falls
 * off and the thin cap stays. Without motion it is only the still thin cap (nothing drawn here).
 */
export function TurukSnow({ box }: { box: HTMLElement | null }) {
  const decor = useDayDecor();
  const motion = !!decor?.motion;
  const dpr = useDpr();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!motion || !box || !c) return;
    const W = TURUK_SNOW_W;
    const H = TURUK_SNOW_H;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext("2d");
    const mask = document.createElement("canvas");
    mask.width = c.width;
    mask.height = c.height;
    const m = mask.getContext("2d", { willReadFrequently: true });
    const full = new Image();
    full.src = turukSnowFull;
    let raf = 0;
    let gone = false;

    const draw = () => {
      raf = 0;
      if (!g || gone) return;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = "source-over";
      g.drawImage(mask, 0, 0);
      g.globalCompositeOperation = "source-in";
      if (full.complete) g.drawImage(full, 0, 0, c.width, c.height);
      g.globalCompositeOperation = "source-over";
    };
    const redraw = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    full.addEventListener("load", redraw);

    const addSnowAt = (x: number, y: number) => {
      if (!m) return;
      const r = (9 + Math.random() * 7) * dpr;
      const gr = m.createRadialGradient(x * dpr, y * dpr, 0, x * dpr, y * dpr, r);
      gr.addColorStop(0, "rgba(0,0,0,0.16)");
      gr.addColorStop(1, "rgba(0,0,0,0)");
      m.fillStyle = gr;
      m.beginPath();
      m.arc(x * dpr, y * dpr, r, 0, Math.PI * 2);
      m.fill();
      redraw();
    };

    // Image px per screen px, measured once a frame in rect() (the landers ask it first).
    let k = 1;
    let left = 0;
    let top = 0;
    const off = addSnowTarget({
      rect: () => {
        if (!box.isConnected) return null;
        const r = box.getBoundingClientRect();
        k = r.width > 0 ? W / r.width : 1;
        left = r.left;
        top = r.top;
        return { left: r.left, top: r.top, width: r.width };
      },
      surfaceY: x => {
        const y = surfaceAt(x * k, W, H);
        return y === null ? null : y / k;
      },
      chance: LAND_CHANCE,
      landFade: 0.8,
      land: (x, y) => addSnowAt(x * k, y * k + 2),
      // Asked a little into the stone below the landing point.
      open: (x, y) => showsAt(box, left + x, top + y + 4)
    });

    // Pieces shaken off fall on their own short-lived window canvas, gone when the last is off screen.
    let chunkCanvas: HTMLCanvasElement | null = null;
    let chunkRaf = 0;
    let chunks: Chunk[] = [];
    const endChunks = () => {
      cancelAnimationFrame(chunkRaf);
      chunkRaf = 0;
      chunkCanvas?.remove();
      chunkCanvas = null;
      chunks = [];
    };
    const runChunks = () => {
      if (!chunkCanvas) {
        chunkCanvas = document.createElement("canvas");
        chunkCanvas.dataset.turukChunks = "";
        chunkCanvas.setAttribute("aria-hidden", "true");
        chunkCanvas.className = "fixed inset-0 w-screen h-screen pointer-events-none z-[9998]";
        chunkCanvas.width = Math.round(window.innerWidth * dpr);
        chunkCanvas.height = Math.round(window.innerHeight * dpr);
        document.body.appendChild(chunkCanvas);
      }
      const cg = chunkCanvas.getContext("2d");
      if (!cg) {
        endChunks();
        return;
      }
      let last = performance.now();
      const frame = (t: number) => {
        const dt = Math.min(0.033, Math.max(0, (t - last) / 1000));
        last = t;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        cg.setTransform(dpr, 0, 0, dpr, 0, 0);
        cg.clearRect(0, 0, vw, vh);
        for (const p of chunks) {
          if (p.delay > 0) {
            p.delay -= dt;
            continue;
          }
          p.vy += GRAVITY * dt;
          p.vx *= 1 - 0.6 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const gr = cg.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.1, p.x, p.y, p.r);
          gr.addColorStop(0, "#fff");
          gr.addColorStop(0.7, "#e8eef6");
          gr.addColorStop(1, "rgba(200,214,232,0.85)");
          cg.fillStyle = gr;
          cg.beginPath();
          cg.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          cg.fill();
        }
        chunks = chunks.filter(p => p.y < vh + 20);
        if (chunks.length) chunkRaf = requestAnimationFrame(frame);
        else endChunks();
      };
      if (!chunkRaf) chunkRaf = requestAnimationFrame(frame);
    };

    const onClick = () => {
      box.animate(SHAKE, { duration: 450, easing: "ease-out" });
      if (!m) return;
      let data: Uint8ClampedArray;
      try {
        data = m.getImageData(0, 0, mask.width, mask.height).data;
      } catch {
        return;
      }
      const rc = box.getBoundingClientRect();
      const k = rc.width > 0 ? rc.width / W : 1;
      let n = 0;
      for (let i = 0; i < 4000 && n < MAX_CHUNKS; i++) {
        const x = Math.random() * W;
        const y = Math.random() * H;
        const s = surfaceAt(x, W, H);
        if (s === null || Math.abs(y - s) >= 12) continue;
        if (data[(((y * dpr) | 0) * mask.width + ((x * dpr) | 0)) * 4 + 3] <= 90) continue;
        n++;
        chunks.push({
          x: rc.left + x * k,
          y: rc.top + y * k,
          r: Math.random() < 0.2 ? 2.4 + Math.random() * 1.5 : 1 + Math.random() * 1.3,
          vx: (Math.random() - 0.5) * 70,
          vy: -40 - Math.random() * 90,
          delay: Math.random() * 0.2
        });
      }
      // The extra snow falls off; the thin cap (the image itself) stays.
      m.globalCompositeOperation = "destination-out";
      m.fillStyle = "rgba(0,0,0,0.8)";
      m.fillRect(0, 0, mask.width, mask.height);
      m.globalCompositeOperation = "source-over";
      redraw();
      if (chunks.length) runChunks();
    };
    box.addEventListener("click", onClick);

    return () => {
      gone = true;
      off();
      box.removeEventListener("click", onClick);
      full.removeEventListener("load", redraw);
      cancelAnimationFrame(raf);
      endChunks();
    };
  }, [motion, box, dpr]);

  return (
    <canvas
      ref={ref}
      data-turuk-snow
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none"
    />
  );
}
