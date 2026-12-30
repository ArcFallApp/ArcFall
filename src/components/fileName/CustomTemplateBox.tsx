import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { ipc } from "../../lib/ipc";
import { fieldByKey, type FieldDef } from "../../features/fileName/fields";
import type { Section, TemplateError } from "../../lib/ipc/types";
import { FieldMenu } from "./FieldMenu";
import { useDismiss } from "./SectionBubble";

// Expert mode's hand-written file-name template: the text (without the extension, which Rust
// always adds), Rust's check and approximate example, and the way back to the pills. Rust checks
// and stores it; an invalid text is never saved and stays in the box with the reason under it.

/** What a field picked from the search menu writes: a date comes with a date format, a list as
 *  comma-separated text (`l`, like the pills; a folder refuses `l` with its reason). */
export const fieldSnippet = (def: FieldDef): string =>
  def.type === "date" ? `%(${def.expr}>%Y-%m-%d)s` : def.type === "list" ? `%(${def.expr})l` : `%(${def.expr})s`;

/** How long typing must pause before Rust checks the text. */
export const PREVIEW_DELAY_MS = 300;

export function CustomTemplateBox({
  value,
  editable,
  onSave,
  onBackToPills,
  onExample,
  onInvalid,
  note
}: {
  /** The saved text (or the pills' template); typing starts from it. */
  value: string;
  editable: boolean;
  /** Rust's normalized text, once it is valid and differs from `value`. */
  onSave: (text: string) => void;
  /** Shown only when a hand-written template is saved: deletes it after a confirmation. */
  onBackToPills?: () => void;
  /** The approximate example name (without the extension), null while it is unknown. */
  onExample?: (example: string | null) => void;
  /** Whether Rust refused the text: its example name then means nothing. */
  onInvalid?: (invalid: boolean) => void;
  /** A line above the text (the template is in use / was edited in Expert mode). */
  note?: string;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(value);
  const [error, setError] = useState<TemplateError | null>(null);
  const [confirming, setConfirming] = useState(false);
  const errorId = useId();
  const menuId = useId();
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const searchWrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // The text box's last cursor or selection: where a picked field goes.
  const caret = useRef<{ start: number; end: number } | null>(null);
  const caretAfter = useRef<number | null>(null);
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setQuery("");
  }, []);
  useDismiss(searchWrap, menuOpen, closeMenu);
  const rememberCaret = () => {
    const el = input.current;
    if (el) caret.current = { start: el.selectionStart, end: el.selectionEnd };
  };
  const pick = (picked: Section) => {
    const def = picked.kind === "field" ? fieldByKey(picked.field) : undefined;
    if (!def) return;
    const snippet = fieldSnippet(def);
    const { start, end } = caret.current ?? { start: text.length, end: text.length };
    setText(text.slice(0, start) + snippet + text.slice(end));
    caretAfter.current = start + snippet.length;
    caret.current = { start: start + snippet.length, end: start + snippet.length };
    closeMenu();
  };
  // After a pick: the focus goes back to the text, the cursor right after the field.
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const el = input.current;
    if (at === null || !el) return;
    caretAfter.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  }, [text]);
  const shown = editable ? text : value;
  // Only the newest answer counts: an older, slower one must not overwrite it.
  const asked = useRef(0);
  const first = useRef(true);
  const latest = useRef({ value, onSave, onExample, onInvalid });
  latest.current = { value, onSave, onExample, onInvalid };

  // The check still waiting for the typing pause: leaving the box (blur, closing the `</>` view,
  // another window) runs it at once, so the last change is not lost.
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    clearTimeout(p.timer);
    p.run();
  }, []);
  /** Back to pills: a waiting check and an answer still on its way must not save the old text. */
  const dropPending = () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    asked.current++;
  };
  // Defined before the check's effect: on unmount its cleanup runs first, while the check waits.
  useEffect(() => flush, [flush]);

  useEffect(() => {
    const delay = first.current ? 0 : PREVIEW_DELAY_MS;
    first.current = false;
    const n = ++asked.current;
    const run = () => {
      pending.current = null;
      ipc
        .customTemplatePreview({ text: shown })
        .then(answer => {
          if (n !== asked.current) return;
          setError(answer.error);
          latest.current.onInvalid?.(answer.error !== null);
          latest.current.onExample?.(answer.example);
          if (editable && answer.error === null && answer.normalized !== null && answer.normalized !== latest.current.value) {
            latest.current.onSave(answer.normalized);
          }
        })
        .catch(() => n === asked.current && latest.current.onExample?.(null));
    };
    const timer = setTimeout(run, delay);
    pending.current = { timer, run };
    return () => {
      clearTimeout(timer);
      if (pending.current?.timer === timer) pending.current = null;
    };
  }, [shown, editable]);

  return (
    <div className="space-y-1.5">
      {note && <div className="text-[12px] text-gray-400">{note}</div>}
      <div className="flex items-start gap-1.5 min-h-[36px] px-2 py-1.5 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)]">
        <textarea
          ref={input}
          rows={1}
          value={shown}
          readOnly={!editable}
          spellCheck={false}
          aria-label={t("fileName.customLabel")}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={e => {
            setText(e.target.value);
            rememberCaret();
          }}
          onSelect={rememberCaret}
          onBlur={flush}
          // One line: a line break is never part of a file name.
          onKeyDown={e => e.key === "Enter" && e.preventDefault()}
          className={`flex-1 min-w-0 resize-none [field-sizing:content] bg-transparent font-mono text-[12px] leading-[22px] break-all outline-none ${
            editable ? "text-gray-100" : "text-gray-400 cursor-default"
          }`}
        />
        <span
          title={t("fileName.extLocked")}
          className="shrink-0 inline-flex items-center gap-1 h-[22px] px-1.5 rounded-[4px] border border-[var(--line-strong)] font-mono text-[11px] text-gray-400"
        >
          .%(ext)s
          <Lock size={10} aria-hidden />
          <span className="sr-only">{t("fileName.extLocked")}</span>
        </span>
      </div>
      {editable && (
        <div ref={searchWrap} className="relative">
          <input
            type="text"
            value={query}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            aria-activedescendant={menuOpen ? activeId : undefined}
            placeholder={t("fileName.search")}
            aria-label={t("fileName.search")}
            onFocus={() => setMenuOpen(true)}
            onMouseDown={() => setMenuOpen(true)}
            onChange={e => {
              setQuery(e.target.value);
              setMenuOpen(true);
            }}
            className="w-full h-[26px] px-2 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)] text-[12px] text-gray-100 placeholder:text-gray-500 outline-none"
          />
          {menuOpen && <FieldMenu id={menuId} onActiveId={setActiveId} query={query} onPick={pick} onClose={closeMenu} noSeps />}
        </div>
      )}
      {/* Always there (hidden while empty): a live region added together with its text is often not read. */}
      <div className={error || onBackToPills ? "flex items-start justify-between gap-3" : "sr-only"}>
        <div id={errorId} aria-live="polite" className="text-[12px] text-[var(--err-text)]">
          {error ? t(`fileName.customError.${error}`) : null}
        </div>
        {onBackToPills && !confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="shrink-0 h-6 px-2 rounded-[4px] text-[12px] text-gray-300 hover:text-white hover:bg-white/5"
          >
            {t("fileName.backToPills")}
          </button>
        )}
        {onBackToPills && confirming && (
          <div className="shrink-0 flex items-center gap-1.5">
            <span className="text-[12px] text-[var(--warn-soft)]">{t("fileName.backToPillsConfirm")}</span>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                dropPending();
                onBackToPills();
              }}
              className="h-6 px-2 rounded-[4px] text-[12px] bg-[var(--err-fill)] text-white hover:brightness-110"
            >
              {t("fileName.backToPillsYes")}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="h-6 px-2 rounded-[4px] text-[12px] text-gray-300 hover:text-white"
            >
              {t("fileName.cancel")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
