import { useEffect } from "react";

// The app's Reduce motion setting reaches framer-motion through MotionConfig; CSS animations
// (index.css) read it from this class on <html>.
export function useReduceMotionClass(reduceMotion: boolean) {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("reduce-motion", reduceMotion);
    return () => root.classList.remove("reduce-motion");
  }, [reduceMotion]);
}
