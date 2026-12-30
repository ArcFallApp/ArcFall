import { useEffect, useReducer } from "react";

/** Wall-clock now, re-rendering every second while `active`. Every render reads the clock itself:
 *  a render between two refreshes (a length just picked, the timer just turned on) would otherwise
 *  see up to a second's old time, and rounding the minutes up would show one too many. */
export function useNow(active: boolean): number {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(refresh, 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return Date.now();
}
