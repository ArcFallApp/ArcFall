/// <reference lib="webworker" />
// Draws the snowfall on an OffscreenCanvas in a dedicated worker, so main-thread work (React
// renders, layout, font decoding) no longer freezes the snow.
import { startSnowfall, type SnowfallConfig, type SnowfallHandle } from "./snowfallEngine";

export type SnowfallWorkerMessage =
  | { type: "init"; canvas: OffscreenCanvas; width: number; height: number; config: SnowfallConfig }
  | { type: "resize"; width: number; height: number }
  | { type: "stop" };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let canvas: OffscreenCanvas | null = null;
let handle: SnowfallHandle | null = null;

const requestFrame =
  typeof scope.requestAnimationFrame === "function"
    ? (cb: (time: number) => void) => scope.requestAnimationFrame(cb)
    : (cb: (time: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number;
const cancelFrame =
  typeof scope.cancelAnimationFrame === "function"
    ? (id: number) => scope.cancelAnimationFrame(id)
    : (id: number) => clearTimeout(id);

scope.onmessage = (event: MessageEvent<SnowfallWorkerMessage>) => {
  const msg = event.data;
  if (msg.type === "init") {
    canvas = msg.canvas;
    canvas.width = msg.width;
    canvas.height = msg.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    handle = startSnowfall({ ctx, requestFrame, cancelFrame, now: () => performance.now() }, msg.config, msg.width, msg.height);
  } else if (msg.type === "resize" && canvas) {
    canvas.width = msg.width;
    canvas.height = msg.height;
    handle?.resize(msg.width, msg.height);
  } else if (msg.type === "stop") {
    handle?.stop();
    handle = null;
    scope.close();
  }
};
