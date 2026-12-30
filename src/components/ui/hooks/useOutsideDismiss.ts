import { useEffect } from "react";

type RefLike = { current: HTMLElement | null };

interface Options {
  enabled?: boolean;
  refs: RefLike[];
  onDismiss: () => void;
  eventName?: "mousedown" | "pointerdown" | "click";
}

export function useOutsideDismiss({ enabled = true, refs, onDismiss, eventName = "mousedown" }: Options) {
  useEffect(() => {
    if (!enabled) return;

    const handle = (e: MouseEvent | PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      const isInside = refs.some(ref => ref.current && ref.current.contains(target));
      if (!isInside) onDismiss();
    };

    document.addEventListener(eventName, handle, { capture: true });
    return () => document.removeEventListener(eventName, handle, { capture: true } as any);
  }, [enabled, refs, onDismiss, eventName]);
}
