import { Check } from "lucide-react";
import { useEffect, useRef } from "react";
import { Popover } from "../ui/Popover";
import { useI18n } from "../../hooks/useI18n";
import type { CookieBrowser } from "../../lib/ipc/types";

export type ChosenCookieBrowser = Exclude<CookieBrowser, "none">;

// Firefox works on Windows; Chrome/Edge's newer encryption mostly blocks yt-dlp even when closed;
// the other Chromium browsers only while closed (spec: cookies design, 🍪 button).
const ROWS: Array<{ id: ChosenCookieBrowser; badge?: string; note?: string }> = [
  { id: "firefox", badge: "url.cookie.recommended" },
  { id: "chrome", note: "url.cookie.note.mostlyFails" },
  { id: "edge", note: "url.cookie.note.mostlyFails" },
  { id: "brave", note: "url.cookie.note.closedOnly" },
  { id: "opera", note: "url.cookie.note.closedOnly" },
  { id: "vivaldi", note: "url.cookie.note.closedOnly" }
];

interface Props {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  /** Esc, a click outside, or after a pick. */
  onClose: () => void;
  onPick: (browser: ChosenCookieBrowser) => void;
  current?: CookieBrowser;
  placement?: "bottom-center" | "top-center";
}

/** Which browser's cookies to use; picking one also turns cookies on (the caller's job). */
export function CookieBrowserMenu({ open, anchorRef, onClose, onPick, current, placement = "bottom-center" }: Props) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const rows = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]") ?? []);

  // Opening puts the keyboard on the checked browser (else the first).
  useEffect(() => {
    if (!open) return;
    const all = rows();
    (all.find(r => r.getAttribute("aria-checked") === "true") ?? all[0])?.focus();
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      anchorRef.current?.focus();
      return;
    }
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "ArrowDown" ? (at + 1) % all.length
      : e.key === "ArrowUp" ? (at - 1 + all.length) % all.length
      : e.key === "Home" ? 0
      : e.key === "End" ? all.length - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    all[next]?.focus();
  };

  return (
    <Popover open={open} anchorRef={anchorRef} onClose={onClose} placement={placement} offset={6} withArrow>
      <div ref={menuRef} role="menu" aria-label={t("url.cookie.menu.title")} className="w-72 p-2" onKeyDown={onKeyDown}>
        <div className="px-3 pt-1 pb-2 text-[12px] font-semibold text-[var(--text-icon)]">{t("url.cookie.menu.title")}</div>
        {ROWS.map(row => {
          const checked = current === row.id;
          return (
            <button
              key={row.id}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              data-browser={row.id}
              tabIndex={-1}
              onClick={() => {
                onPick(row.id);
                onClose();
                anchorRef.current?.focus();
              }}
              className="w-full flex items-start gap-2 px-3 py-2 rounded-md text-left hover:bg-white/5 transition"
            >
              <span className="w-4 pt-0.5 shrink-0 text-[var(--accent)]">{checked && <Check size={14} />}</span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-strong)]">
                  {t(`settings.option.browser.${row.id}`)}
                  {row.badge && (
                    <span className="px-1.5 py-px rounded-full text-[10px] font-semibold bg-[rgb(var(--accent-rgb)/0.12)] text-[var(--accent)]">
                      {t(row.badge)}
                    </span>
                  )}
                </span>
                {row.note && <span className="block text-[11px] leading-snug text-[var(--text-muted)]">{t(row.note)}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
