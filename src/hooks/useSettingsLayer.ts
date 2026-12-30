import { useEffect, useRef, type RefObject } from "react";
import { layerAboveSettingsOpen } from "./useSettingsShortcut";

/**
 * While `open`, Escape closes this popup of the settings window and nothing else. The listener runs
 * in the capture phase, before the window's own Escape handler (useSettingsShortcut), and stops the
 * key there. A layer above the settings window (What's new, import preview) keeps the key.
 */
export function useEscapeToClose(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || layerAboveSettingsOpen()) return;
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Focus for a modal panel: moved into it when it opens, kept in it with Tab / Shift+Tab, given back
 * to the element that had it when it closes. Focus in another layer (a dialog above the panel)
 * is left alone; focus lost to the page comes back on the next Tab. `covered`: whether a layer
 * above the panel is open (it keeps Tab); the settings window's layers by default.
 */
export function useFocusTrap(
  panel: RefObject<HTMLElement | null>,
  open: boolean,
  covered: () => boolean = layerAboveSettingsOpen
) {
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      const root = panel.current;
      if (e.key !== "Tab" || !root || coveredRef.current()) return;
      // A control with tabindex -1 (a radio group's unchecked options) is out of the tab order.
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.tabIndex >= 0);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && root.contains(active);
      if (!inside && active && active !== document.body) return;
      // The app blocks Tab everywhere (useBlockTabKey), so the trap moves focus itself on every press.
      e.preventDefault();
      const at = inside && active instanceof HTMLElement ? items.indexOf(active) : -1;
      if (at === -1) {
        // Focus on something outside the tab order (the panel, a popup in it): the control after
        // it, or before it with Shift, in document order; past either end, the other end.
        const after = (el: HTMLElement) => !!((active?.compareDocumentPosition(el) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING);
        const next = inside ? (e.shiftKey ? items.filter(el => !after(el)).at(-1) : items.find(after)) : undefined;
        (next ?? (e.shiftKey ? last : first)).focus();
      } else if (e.shiftKey) {
        (at === 0 ? last : items[at - 1]).focus();
      } else {
        (at === items.length - 1 ? first : items[at + 1]).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous?.isConnected) previous.focus();
    };
  }, [panel, open]);
}
