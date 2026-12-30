import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";
const query = () => (typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null);

function subscribe(onChange: () => void) {
  const mq = query();
  if (!mq) return () => {};
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** The system's "reduce motion", followed live. framer-motion's useReducedMotion reads it once
 * per mount, so a change while the app is open went unseen until a restart. */
export function useSystemReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false, () => false);
}
