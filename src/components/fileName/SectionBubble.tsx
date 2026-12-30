import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronRight, X } from "lucide-react";
import { useEscapeToClose } from "../../hooks/useSettingsLayer";
import { useI18n } from "../../hooks/useI18n";
import { fieldByKey, FIELDS } from "../../features/fileName/fields";
import { DATE_FORMATS, formatSampleDate, isFallbackFor } from "../../features/fileName/exampleName";
import { sepKeySchema, type DateFormatKey, type Mods, type Section, type TemplateError } from "../../lib/ipc/types";
import { Switch } from "../settings/controls";
import { fieldCode, sepShown } from "./FieldMenu";

// A pill's bubble (the section popover): the options its type has, each change reported at
// once; the free texts (default value, custom date format) after Rust's check (fileNameCheck),
// shortly after typing stops or at once when the box is left.

/**
 * Closes on a press outside `inside` or on Escape while `open`. Escape is taken before the window
 * under it (settings window, folder window) sees it, so only this popup closes.
 */
export function useDismiss(inside: RefObject<HTMLElement>, open: boolean, close: () => void) {
  useEscapeToClose(open, close);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (inside.current && !inside.current.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [inside, open, close]);
}

/** Room a bubble needs above its pill before it is measured; with less it opens below. */
const ROOM_ABOVE = 150;

/** The top edge of what can show the bubble: the nearest scrolling ancestor, else the window (the
 * page itself scrolls: the body is the window, not a box that clips). */
const visibleTop = (el: HTMLElement): number => {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden") return Math.max(0, p.getBoundingClientRect().top);
  }
  // The window: the app's top bar stays over the page, so what is under it does not show.
  const bar = document.querySelector("header");
  const pos = bar ? getComputedStyle(bar).position : "";
  return bar && (pos === "sticky" || pos === "fixed") ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
};

/** The bottom edge of what can show the bubble: the nearest scrolling ancestor, else the window. */
const visibleBottom = (el: HTMLElement): number => {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden") return Math.min(window.innerHeight, p.getBoundingClientRect().bottom);
  }
  return window.innerHeight;
};

/** The gap between the pill and the bubble (mt-2 / mb-2), and the bubble and the visible edge. */
const GAP = 8;

/** The right edge of what can show the bubble: the nearest scrolling ancestor, else the window. */
const visibleRight = (el: HTMLElement): number => {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const { overflowX } = getComputedStyle(p);
    if (overflowX === "auto" || overflowX === "scroll" || overflowX === "hidden") return p.getBoundingClientRect().right;
  }
  return window.innerWidth;
};

/** The bubble's width (w-[300px]). */
const WIDTH = 300;

/** "%Y-%m-%d" → "YYYY-MM-DD". */
const datePattern = (strftime: string) =>
  strftime.replace(/%[YmdB]/g, c => ({ "%Y": "YYYY", "%m": "MM", "%d": "DD", "%B": "Month" })[c] ?? c);

/** The mods without unset values; `undefined` when none is left. */
const cleanMods = (m: Mods): Mods | undefined => {
  const out: Mods = {};
  if (m.maxLength) out.maxLength = m.maxLength;
  if (m.sanitize) out.sanitize = true;
  if (m.sanitize && m.asciiOnly) out.asciiOnly = true;
  if (m.padding) out.padding = m.padding;
  if (m.dateFormat) out.dateFormat = m.dateFormat;
  if (m.folder) out.folder = true;
  if (m.defaultText) out.defaultText = m.defaultText;
  if (m.altField) out.altField = m.altField;
  if (m.customDate) out.customDate = m.customDate;
  return Object.keys(out).length ? out : undefined;
};

/** How long typing must stop before a text is checked and saved. */
const TEXT_DELAY = 400;

/** A number input's value in 0..max (0 = off). */
const clampInt = (raw: string, max: number) => {
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? 0 : Math.min(max, Math.max(0, n));
};

/** One option: its title and text, and its control, which the text describes (`descId`). A switch
 * sits left of its title (`inline`); any other control fills the width under the text. */
function Option({
  title,
  desc,
  inline,
  children
}: {
  title: string;
  desc: string;
  inline?: boolean;
  children: (descId: string) => ReactNode;
}) {
  const descId = useId();
  const text = (
    <div className="min-w-0">
      <div className="text-[12px] font-medium leading-[17px] text-gray-100">{title}</div>
      <div id={descId} className="text-[11px] leading-[14px] text-gray-500">
        {desc}
      </div>
    </div>
  );
  return inline ? (
    <div className="flex items-start gap-2.5 py-1.5">
      <div className="shrink-0 pt-0.5">{children(descId)}</div>
      {text}
    </div>
  ) : (
    <div className="py-1.5">
      {text}
      <div className="pt-1.5">{children(descId)}</div>
    </div>
  );
}

/** A whole-number box: a value is reported as it is typed; a cleared box stays empty until it is
 * left, then means none (0). */
function NumberBox({
  value,
  max,
  label,
  describedBy,
  onValue
}: {
  value: number;
  max: number;
  label: string;
  describedBy: string;
  onValue: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={0}
      max={max}
      aria-label={label}
      aria-describedby={describedBy}
      value={draft ?? value}
      onChange={e => {
        const raw = e.target.value;
        setDraft(raw.trim() === "" ? "" : null);
        if (raw.trim() !== "") onValue(clampInt(raw, max));
      }}
      onBlur={() => {
        if (draft === "") onValue(0);
        setDraft(null);
      }}
      className={numberClass}
    />
  );
}

/** A free-text box: checked and saved `TEXT_DELAY` after typing stops, at once when left or when
 * the bubble closes. A refused text stays in the box with the reason under it (always-present
 * live region); nothing is saved. */
function TextBox({
  value,
  label,
  describedBy,
  placeholder,
  autoFocus,
  maxLength = 150,
  onCommit,
  onEmptied
}: {
  value: string;
  label: string;
  describedBy: string;
  placeholder?: string;
  autoFocus?: boolean;
  maxLength?: number;
  /** Checks and saves the text; answers the reason it was refused, or null. */
  onCommit: (text: string) => Promise<TemplateError | null>;
  /** The box was left empty. */
  onEmptied?: () => void;
}) {
  const { t } = useI18n();
  const errorId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<TemplateError | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const latest = useRef({ draft, onCommit });
  latest.current = { draft, onCommit };
  const flush = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const sent = latest.current.draft;
    if (sent === null) return;
    void latest.current
      .onCommit(sent)
      .then(reason => {
        if (!alive.current) return;
        setError(reason);
        // Typing that went on meanwhile stays.
        if (reason === null && latest.current.draft === sent) setDraft(null);
      })
      .catch(() => undefined);
  };
  // On close the pending text is checked and saved at once (flush reads the latest values).
  // Set again on (re)mount: StrictMode unmounts and mounts once more in development.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== undefined) flush();
    };
  }, []);
  return (
    <div className="w-full">
      <input
        type="text"
        aria-label={label}
        aria-describedby={error ? `${describedBy} ${errorId}` : describedBy}
        aria-invalid={error !== null}
        placeholder={placeholder}
        autoFocus={autoFocus}
        maxLength={maxLength}
        spellCheck={false}
        value={draft ?? value}
        onChange={e => {
          setDraft(e.target.value);
          latest.current.draft = e.target.value;
          clearTimeout(timer.current);
          timer.current = setTimeout(flush, TEXT_DELAY);
        }}
        onBlur={() => {
          const empty = (latest.current.draft ?? value).trim() === "";
          flush();
          if (empty) onEmptied?.();
        }}
        className={`w-full h-7 px-2 rounded-[4px] border bg-[var(--bg-field)] text-[12px] text-gray-100 outline-none focus:border-[var(--accent)] ${
          error ? "border-[var(--err-text)]" : "border-[var(--line-strong)]"
        }`}
      />
      <div id={errorId} aria-live="polite" className="text-[11px] leading-snug text-[var(--err-text)] empty:hidden pt-1">
        {error ? t(`fileName.customError.${error}`) : null}
      </div>
    </div>
  );
}

const numberClass =
  "w-full h-7 px-2 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)] text-[12px] text-gray-100 outline-none focus:border-[var(--accent)]";

export function SectionBubble({
  section,
  folderLevelsFull,
  boundTo = null,
  onChange,
  onCheck = async () => null,
  onClose
}: {
  section: Section;
  /** The field right after a separator or text, which a text goes with (`always`: it is always
   * written, so the text is too); null when none follows. */
  boundTo?: { field: string; always: boolean } | null;
  /** Five folder levels are used: a field that is not one of them cannot become a folder. */
  folderLevelsFull: boolean;
  onChange: (section: Section) => void;
  /** Why Rust would refuse the list with this section in it, or null (the free texts). */
  onCheck?: (section: Section) => Promise<TemplateError | null>;
  onClose: () => void;
}) {
  const { t, rich } = useI18n();
  const self = useRef<HTMLDivElement>(null);
  // The pill holds the bubble: a press on the pill is not outside it.
  const pill = useRef<HTMLElement | null>(null);
  const [below, setBelow] = useState(false);
  const [toLeft, setToLeft] = useState(false);
  // A bubble taller than the room it opens into scrolls inside (the fallback options make it tall).
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  // The side it opened on; unfolding a part later only changes how tall it may be.
  const side = useRef<boolean | null>(null);
  /** Measures the bubble: its whole height (scrollHeight when capped), the room above and below. */
  const place = () => {
    pill.current = self.current?.parentElement ?? null;
    const el = pill.current;
    const box = self.current;
    if (!el || !box) return;
    const height = Math.max(box.offsetHeight, box.scrollHeight);
    const rect = el.getBoundingClientRect();
    const roomAbove = rect.top - visibleTop(el) - GAP * 2;
    const roomBelow = visibleBottom(el) - rect.bottom - GAP * 2;
    if (side.current === null) {
      // Above when it fits there (gaps included); else below when it fits there; else the roomier side.
      side.current = roomAbove < Math.max(height, ROOM_ABOVE) && (height <= roomBelow || roomBelow > roomAbove);
      setBelow(side.current);
      setToLeft(rect.left + WIDTH > visibleRight(el));
    }
    const room = side.current ? roomBelow : roomAbove;
    setMaxHeight(height > room && room > 0 ? room : undefined);
  };
  useDismiss(pill, true, onClose);
  // The bubble takes the focus (Tab then reaches its options); closing gives it back to what
  // opened it, unless the focus has moved on elsewhere (a click on another control).
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = self.current;
    box?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || box?.contains(now))) opener.focus({ preventScroll: true });
    };
  }, []);

  const def = section.kind === "field" ? fieldByKey(section.field) : undefined;
  const name = section.kind === "text" ? t("fileName.sep.text") : section.kind === "sep" ? t(`fileName.sep.${section.sep}`) : t(`fileName.field.${section.field}`);
  const code = section.kind === "text" ? section.text : section.kind === "sep" ? sepShown(section.sep) : def ? fieldCode(def) : "";
  const group = section.kind !== "field" ? "sep" : (def?.group ?? "general");
  const mods: Mods = section.kind === "field" ? (section.mods ?? {}) : {};

  const setMods = (patch: Partial<Mods>) => {
    if (section.kind !== "field") return;
    const next = cleanMods({ ...mods, ...patch });
    onChange(next ? { kind: "field", field: section.field, mods: next } : { kind: "field", field: section.field });
  };

  const type = def?.type;
  const isFolder = !!mods.folder;
  const fieldWith = (patch: Partial<Mods>): Section | null => {
    if (section.kind !== "field") return null;
    const next = cleanMods({ ...mods, ...patch });
    return next ? { kind: "field", field: section.field, mods: next } : { kind: "field", field: section.field };
  };
  // What the bubble shows now: a check answers later, after other changes may have been made.
  const latest = useRef({ section, onChange });
  latest.current = { section, onChange };
  // "Back to the list" was pressed: a custom date still being typed is dropped, not saved.
  const customDropped = useRef(false);
  /** A free text: saved only when Rust's check takes it, onto the mods as they are by then. */
  const commitText = async (patch: Partial<Mods>): Promise<TemplateError | null> => {
    const dropped = () => "customDate" in patch && customDropped.current;
    const next = fieldWith(patch);
    if (!next || dropped()) return null;
    const reason = await onCheck(next);
    const now = latest.current.section;
    if (reason !== null || dropped() || now.kind !== "field" || section.kind !== "field" || now.field !== section.field) return reason;
    const merged = cleanMods({ ...(now.mods ?? {}), ...patch });
    latest.current.onChange(merged ? { kind: "field", field: now.field, mods: merged } : { kind: "field", field: now.field });
    return null;
  };
  /** Presets picked in this bubble: a text checked before a pick is not saved after it. */
  const picks = useRef(0);
  /** The user's own text in a separator's place: saved only when Rust's check takes it, and only
   * while this place still holds a separator or a text, and no preset was picked meanwhile (a
   * press on one leaves the box first, which sends its text to the check). An emptied box saves
   * nothing. */
  const commitSepText = async (text: string): Promise<TemplateError | null> => {
    if (text.trim() === "") return null;
    const next: Section = { kind: "text", text };
    const pick = picks.current;
    const reason = await onCheck(next);
    const now = latest.current.section;
    if (picks.current !== pick) return null;
    if (reason !== null || now.kind === "field") return reason;
    if (now.kind !== "text" || now.text !== text) latest.current.onChange(next);
    return null;
  };
  const fallbacks = def ? FIELDS.filter(f => isFallbackFor(def, f)) : [];
  const [customOpen, setCustomOpen] = useState(false);
  const showCustom = type === "date" && (!!mods.customDate || customOpen);
  // The fallback options are folded (most names need none) unless one is already set.
  const [fallbackOpen, setFallbackOpen] = useState(!!mods.defaultText || !!mods.altField);
  const fallbackId = useId();
  // Measured on opening, and again when a part unfolds or folds.
  useLayoutEffect(place, [fallbackOpen, showCustom]);

  return (
    <div
      ref={self}
      role="dialog"
      aria-label={name}
      tabIndex={-1}
      draggable={false}
      onDragStart={e => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={maxHeight === undefined ? undefined : { maxHeight: `${maxHeight}px`, overflowY: "auto" }}
      className={`absolute ${toLeft ? "right-0" : "left-0"} z-40 ${below ? "top-full mt-2" : "bottom-full mb-2"} w-[300px] cursor-default rounded-lg border border-[var(--line-strong)] bg-[var(--bg-raised)] shadow-[0_18px_36px_rgba(0,0,0,0.55)] px-[15px] py-[11px] text-left whitespace-normal font-normal`}
    >
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-[var(--line)]">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-gray-100">{name}</div>
          <div className="font-mono text-[11px] text-gray-500 whitespace-pre">{code}</div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: `var(--group-${group})` }}>
            {t(`fileName.group.${group}`)}
          </span>
          <button
            type="button"
            aria-label={t("fileName.bubble.close")}
            onClick={onClose}
            className="text-gray-400 hover:text-white"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {section.kind !== "field" && (
        <Option
          title={t("fileName.bubble.textLabel")}
          desc={
            boundTo && !boundTo.always
              ? rich("fileName.bubble.textBound", { values: { field: t(`fileName.field.${boundTo.field}`) } })
              : t("fileName.bubble.textAlways")
          }
        >
          {descId => (
            <TextBox
              value={section.kind === "text" ? section.text : ""}
              label={t("fileName.bubble.textLabel")}
              describedBy={descId}
              placeholder={t("fileName.bubble.textPlaceholder")}
              maxLength={40}
              onCommit={commitSepText}
            />
          )}
        </Option>
      )}

      {section.kind !== "field" && (
        <div className="pt-2">
          <div className="text-[12px] font-medium text-gray-100 pb-1.5">{t("fileName.bubble.separator")}</div>
          <div
            role="radiogroup"
            aria-label={t("fileName.bubble.separator")}
            onKeyDown={e => {
              // One tab stop; the arrows pick the next preset and take the focus with them.
              const opts = sepKeySchema.options;
              const at = opts.indexOf((e.target as HTMLElement).dataset.sep as (typeof opts)[number]);
              if (at < 0) return;
              const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
              const to = e.key === "Home" ? 0 : e.key === "End" ? opts.length - 1 : step ? (at + step + opts.length) % opts.length : -1;
              if (to < 0) return;
              e.preventDefault();
              e.currentTarget.querySelector<HTMLElement>(`[data-sep="${opts[to]}"]`)?.focus();
              // On a text they only move: an arrow press must not throw the typed text away.
              if (section.kind === "text") return;
              picks.current += 1;
              if (to !== at) onChange({ kind: "sep", sep: opts[to] });
            }}
            className="grid grid-cols-5 gap-1"
          >
            {sepKeySchema.options.map((sep, n) => {
              const on = section.kind === "sep" && sep === section.sep;
              // A text has no preset picked: the first one is the tab stop.
              const stop = on || (section.kind === "text" && n === 0);
              const label = t(`fileName.sep.${sep}`);
              return (
                <button
                  key={sep}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={stop ? 0 : -1}
                  data-sep={sep}
                  aria-label={label}
                  title={label}
                  onClick={() => {
                    picks.current += 1;
                    onChange({ kind: "sep", sep });
                  }}
                  className={`h-7 rounded-[4px] border font-mono text-[11.5px] whitespace-pre transition-colors ${
                    on
                      ? "bg-[var(--accent-fill)] border-[var(--accent)] text-white"
                      : "border-[var(--line-strong)] text-gray-200 hover:bg-white/5"
                  }`}
                >
                  {sep === "space" ? "␣" : sepShown(sep).trim()}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showCustom && (
        <Option title={t("fileName.bubble.customDateLabel")} desc={t("fileName.bubble.customDateDesc")}>
          {descId => (
            <div className="flex flex-col items-start gap-1">
              <TextBox
                value={mods.customDate ?? ""}
                label={t("fileName.bubble.customDateLabel")}
                describedBy={descId}
                placeholder="%Y-%m-%d"
                autoFocus={customOpen && !mods.customDate}
                onCommit={text => commitText({ customDate: text.trim() || undefined })}
                onEmptied={() => setCustomOpen(false)}
              />
              <button
                type="button"
                onClick={() => {
                  customDropped.current = true;
                  setCustomOpen(false);
                  setMods({ customDate: undefined });
                }}
                className="text-[11px] text-[var(--accent)] hover:underline"
              >
                {t("fileName.bubble.presetDate")}
              </button>
            </div>
          )}
        </Option>
      )}

      {type === "date" && !showCustom && (
        <Option title={t("fileName.bubble.dateFormat")} desc={t("fileName.bubble.dateFormatDesc")}>
          {descId => (
            <div className="flex flex-col items-start gap-1">
            <select
              aria-label={t("fileName.bubble.dateFormat")}
              aria-describedby={descId}
              value={mods.dateFormat ?? "ymd-dash"}
              onChange={e => setMods({ dateFormat: e.target.value as DateFormatKey })}
              className="h-7 w-full px-1.5 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)] text-[12px] text-gray-100 outline-none focus:border-[var(--accent)]"
            >
              {DATE_FORMATS.map(d => (
                <option key={d.key} value={d.key}>
                  {`${datePattern(d.strftime)} (${formatSampleDate(d.key)})`}
                </option>
              ))}
            </select>
              <button
                type="button"
                onClick={() => {
                  customDropped.current = false;
                  setCustomOpen(true);
                }} className="text-[11px] text-[var(--accent)] hover:underline">
                {t("fileName.bubble.customDate")}
              </button>
            </div>
          )}
        </Option>
      )}

      {type === "numeric" && (
        <Option title={t("fileName.bubble.padding")} desc={t("fileName.bubble.paddingDesc")}>
          {descId => (
            <NumberBox value={mods.padding ?? 0} max={10} label={t("fileName.bubble.padding")} describedBy={descId} onValue={n => setMods({ padding: n })} />
          )}
        </Option>
      )}

      {(type === "string" || type === "list") && (
        <Option title={t("fileName.bubble.maxLength")} desc={t("fileName.bubble.maxLengthDesc")}>
          {descId => (
            <NumberBox value={mods.maxLength ?? 0} max={500} label={t("fileName.bubble.maxLength")} describedBy={descId} onValue={n => setMods({ maxLength: n })} />
          )}
        </Option>
      )}

      {type === "string" && (
        <>
          <Option inline title={t("fileName.bubble.sanitize")} desc={t("fileName.bubble.sanitizeDesc")}>
            {descId => <Switch label={t("fileName.bubble.sanitize")} describedBy={descId} checked={!!mods.sanitize} onChange={v => setMods({ sanitize: v })} />}
          </Option>
          {mods.sanitize && (
            <Option inline title={t("fileName.bubble.ascii")} desc={t("fileName.bubble.asciiDesc")}>
              {descId => <Switch label={t("fileName.bubble.ascii")} describedBy={descId} checked={!!mods.asciiOnly} onChange={v => setMods({ asciiOnly: v })} />}
            </Option>
          )}
        </>
      )}

      {section.kind === "field" && type !== "list" && (
        <Option
          inline
          title={t("fileName.bubble.folder")}
          desc={folderLevelsFull && !isFolder ? t("fileName.bubble.folderFull") : t("fileName.bubble.folderDesc")}
        >
          {descId => (
            <Switch
              label={t("fileName.bubble.folder")}
              describedBy={descId}
              checked={isFolder}
              disabled={folderLevelsFull && !isFolder}
              onChange={v => setMods({ folder: v })}
            />
          )}
        </Option>
      )}

      {section.kind === "field" && (
        <div role="group" aria-label={t("fileName.bubble.fallback")} className="mt-1 pt-1.5 border-t border-[var(--line)]">
          <button
            type="button"
            aria-expanded={fallbackOpen}
            aria-controls={fallbackId}
            onClick={() => setFallbackOpen(o => !o)}
            className="flex w-full items-center gap-1 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-gray-500 hover:text-gray-300"
          >
            <ChevronRight size={12} aria-hidden="true" className={`transition-transform ${fallbackOpen ? "rotate-90" : ""}`} />
            {t("fileName.bubble.fallback")}
          </button>
          {fallbackOpen && (
            <div id={fallbackId}>
              <Option title={t("fileName.bubble.defaultText")} desc={t("fileName.bubble.defaultTextDesc")}>
                {descId => (
                  <TextBox
                    value={mods.defaultText ?? ""}
                    label={t("fileName.bubble.defaultText")}
                    describedBy={descId}
                    onCommit={text => commitText({ defaultText: text.trim() || undefined })}
                  />
                )}
              </Option>
              {fallbacks.length > 0 && (
                <Option title={t("fileName.bubble.altField")} desc={t("fileName.bubble.altFieldDesc")}>
                  {descId => (
                    <select
                      aria-label={t("fileName.bubble.altField")}
                      aria-describedby={descId}
                      value={mods.altField ?? ""}
                      onChange={e => setMods({ altField: e.target.value || undefined })}
                      className="h-7 w-full px-1.5 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)] text-[12px] text-gray-100 outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">{t("fileName.bubble.altNone")}</option>
                      {fallbacks.map(f => (
                        <option key={f.key} value={f.key}>
                          {t(`fileName.field.${f.key}`)}
                        </option>
                      ))}
                    </select>
                  )}
                </Option>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
