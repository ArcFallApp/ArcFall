/** Between frames while the window is away (hidden in the tray, where the page reads hidden). */
export const AWAY_MS = 250;

// Not focus: a window that shows behind another is still being looked at, and slowed down its
// flakes crawled while the worker's snowfall kept falling.
const away = () => document.visibilityState === "hidden";

/**
 * Calls `frame` every animation frame while the window shows, and only a few times a second while
 * it is hidden, so winter's loops cost little when nobody is looking. Returns the stop function.
 */
export function startFrameLoop(frame: (t: number) => void): () => void {
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const tick = (t: number) => {
    if (stopped) return;
    frame(t);
    next();
  };
  const next = () => {
    if (stopped) return;
    if (away()) timer = setTimeout(() => tick(performance.now()), AWAY_MS);
    else raf = requestAnimationFrame(tick);
  };
  next();
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  };
}
