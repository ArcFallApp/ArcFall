import { useEffect, useState } from "react";

const read = () => (typeof window !== "undefined" && window.devicePixelRatio) || 1;

/** The screen's scale (device pixels per CSS px), updated when the window moves to a monitor with another one. */
export function useDpr(): number {
  const [dpr, setDpr] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(read());
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [dpr]);
  return dpr;
}
