import { useEffect, useRef } from "react";
import { startSnowfall, type SnowfallConfig } from "./snowfallEngine";
import type { SnowfallWorkerMessage } from "./snowfall.worker";

export interface Snowfall {
  count?: number;
  minSize?: number;
  maxSize?: number;
  speed?: number;
  wind?: number;
  color?: string;
  opacity?: number;
  drift?: boolean;
  /** 0–100 arası yoğunluk yüzdesi. 100 = tam, 50 = yarısı kadar kar. */
  intensity?: number;
}

interface SnowfallSystemProps {
  enabled?: boolean;
  config?: Snowfall;
}

// ---- DEFAULT CONFIG ----
const DEFAULT_CONFIG: Required<Snowfall> = {
  count: 120,
  minSize: 1,
  maxSize: 3,
  speed: 1,
  wind: 0.4,
  color: "#ffffff",
  opacity: 0.9,
  drift: true,
  intensity: 100
};

const canUseWorker = () =>
  typeof Worker !== "undefined" &&
  typeof OffscreenCanvas !== "undefined" &&
  typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function";

export function Snowfall({ enabled = true, config = {} }: SnowfallSystemProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // Merge user config + defaults
  const { count, minSize, maxSize, speed, wind, color, opacity, drift, intensity } = {
    ...DEFAULT_CONFIG,
    ...config
  };

  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (!container) return;

    // A fresh canvas per effect run: control of a canvas can be handed to a worker only once,
    // and StrictMode runs this effect twice in development.
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    container.appendChild(canvas);

    const cfg: SnowfallConfig = { count, minSize, maxSize, speed, wind, color, opacity, drift, intensity };
    let resizeTo: (width: number, height: number) => void;
    let stop: () => void;

    if (canUseWorker()) {
      // Off the main thread: UI work no longer freezes the snow.
      const worker = new Worker(new URL("./snowfall.worker.ts", import.meta.url), { type: "module" });
      const offscreen = canvas.transferControlToOffscreen();
      const post = (msg: SnowfallWorkerMessage, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);
      post({ type: "init", canvas: offscreen, width: window.innerWidth, height: window.innerHeight, config: cfg }, [offscreen]);
      resizeTo = (width, height) => post({ type: "resize", width, height });
      stop = () => {
        post({ type: "stop" });
        // The worker closes itself after stopping; terminate shortly after as a safety net.
        setTimeout(() => worker.terminate(), 1000);
      };
    } else {
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        canvas.remove();
        return;
      }
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      const handle = startSnowfall(
        {
          ctx,
          requestFrame: cb => requestAnimationFrame(cb),
          cancelFrame: id => cancelAnimationFrame(id),
          now: () => performance.now()
        },
        cfg,
        canvas.width,
        canvas.height
      );
      resizeTo = (width, height) => {
        canvas.width = width;
        canvas.height = height;
        handle.resize(width, height);
      };
      stop = () => handle.stop();
    }

    const resize = () => resizeTo(window.innerWidth, window.innerHeight);
    window.addEventListener("resize", resize);

    return () => {
      window.removeEventListener("resize", resize);
      stop();
      canvas.remove();
    };
  }, [enabled, count, minSize, maxSize, speed, wind, color, opacity, drift, intensity]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="fixed top-0 left-0 w-screen h-screen pointer-events-none z-[9999]"
    />
  );
}
