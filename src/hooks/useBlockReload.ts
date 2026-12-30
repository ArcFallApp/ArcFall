import { useEffect } from "react";

const EDITABLE = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

const isReloadKey = (e: KeyboardEvent) =>
  e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r");

// A reload would wipe the screen state while downloads keep running in Rust, so the installed
// build swallows F5 / Ctrl+R and the page's browser menu (which has Reload). Text fields keep
// their menu for paste. Only preventDefault: React's own onContextMenu handlers still run.
// The dev build keeps reload.
export function useBlockReload(enabled: boolean = !import.meta.env.DEV) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (isReloadKey(e)) e.preventDefault();
    };
    const onMenu = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(EDITABLE)) return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onMenu, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("contextmenu", onMenu, true);
    };
  }, [enabled]);
}
