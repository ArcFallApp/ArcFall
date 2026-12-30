import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SecretState } from "../../lib/ipc/types";
import { Eye, EyeOff, FileText, FolderOpen, X } from "lucide-react";

// Controls of the settings window. Each one shows the value Rust stored and reports a change;
// none of them changes what it shows before Rust has accepted the value.

type Base = { label: string; disabled?: boolean };

export function Switch({
  label,
  checked,
  disabled,
  onChange,
  describedBy
}: Base & { checked: boolean; onChange: (v: boolean) => void; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-describedby={describedBy}
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative shrink-0 w-[42px] h-[24px] rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
        checked ? "bg-[var(--accent)]" : "bg-[var(--bg-strong)]"
      } ${disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}
    >
      <span
        className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white transition-transform ${
          checked ? "translate-x-[18px]" : ""
        }`}
      />
    </button>
  );
}

export function SelectControl({
  label,
  value,
  options,
  disabled,
  onChange
}: Base & { value: string | number; options: { value: string | number; label: string }[]; onChange: (v: string) => void }) {
  return (
    <select
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      value={String(value)}
      onChange={e => onChange(e.target.value)}
      className={`min-w-[170px] h-9 px-3 rounded-md bg-[var(--bg-raised)] border border-[var(--line-strong)] text-[13px] text-white focus:outline-none focus:border-[var(--accent)] ${
        disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"
      }`}
    >
      {options.map(o => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * Sends on blur or Enter, only when the text changed. When Rust refuses, the stored value comes
 * back and Rust's message stays under the field until the next edit.
 */
export function TextControl({
  label,
  value,
  disabled,
  busy,
  onCommit
}: Base & {
  value: string;
  /** Waiting for an answer (Rust's confirmation window): the field cannot be edited meanwhile. */
  busy?: boolean;
  /** null = saved; a text = refused, shown under the field; false = not saved and nothing to say
   * (Cancel in Rust's window): the stored value comes back. */
  onCommit: (v: string) => Promise<string | null | false>;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  // The stored value as it is now, also after an answer that arrived while commit waited.
  const latest = useRef(value);
  latest.current = value;
  const typed = useRef(draft);
  typed.current = draft;
  useEffect(() => setDraft(value), [value]);

  const commit = async () => {
    if (draft === value) return;
    const sent = draft;
    const refused = await onCommit(sent);
    if (refused !== null && refused !== false) setError(refused);
    // Also when saved: an edit Rust stores unchanged (only spaces added, then trimmed) does not
    // change `value`, so the field would keep showing the spaces. Typing since then is kept.
    if (typed.current === sent) setDraft(latest.current);
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
      <input
        type="text"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-disabled={disabled || undefined}
        aria-busy={busy || undefined}
        disabled={disabled}
        readOnly={busy}
        value={draft}
        onChange={e => {
          setDraft(e.target.value);
          setError(null);
        }}
        onBlur={() => void commit()}
        onKeyDown={e => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className={`w-[220px] h-9 px-3 rounded-md bg-[var(--bg-raised)] border text-[13px] text-white focus:outline-none ${
          error ? "border-[var(--err)]" : "border-[var(--line-strong)] focus:border-[var(--accent)]"
        } ${disabled ? "opacity-40 cursor-not-allowed" : ""} ${busy ? "opacity-60 cursor-wait" : ""}`}
      />
      </div>
      {error && (
        <div role="alert" className="max-w-[260px] text-right text-[12px] text-[var(--err-text)]">
          {error}
        </div>
      )}
    </div>
  );
}

/**
 * A write-only secret (Ayarlar 3b-1). Nothing saved: an empty field, sent on blur or Enter. Saved:
 * only `shown` (never the value itself) with Change, which opens an empty field, and Clear.
 * A Change left empty goes back without sending anything; clearing is Clear's job.
 */
export function SecretControl({
  label,
  state,
  shown,
  masked,
  multiline,
  warning,
  texts,
  onSave,
  onClear
}: Base & {
  state: SecretState;
  /** What a saved secret shows: "●●●● saved", the user name, or the proxy without its user info. */
  shown: string;
  /** Hidden while typed (passwords, the proxy), with a show/hide button. */
  masked: boolean;
  /** Several lines (the custom headers): Enter makes a new line, leaving the field sends. */
  multiline?: boolean;
  /** Shown under the control whatever the state, e.g. "the password needs a user name". */
  warning?: string | null;
  texts: { change: string; clear: string; unreadable: string; showLabel: string; hideLabel: string };
  onSave: (v: string) => Promise<string | null>;
  onClear: () => Promise<string | null>;
}) {
  const [changing, setChanging] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const editing = state === "none" || changing;
  useEffect(() => {
    if (changing) inputRef.current?.focus();
  }, [changing]);

  const commit = async () => {
    if (draft === "") {
      setChanging(false);
      return;
    }
    const value = draft;
    // The typed secret leaves the screen at once, whatever Rust answers.
    setDraft("");
    setRevealed(false);
    const refused = await onSave(value);
    if (refused !== null) {
      setError(refused);
      // Several lines are not typed again for one wrong line: they come back, still hidden.
      if (multiline) setDraft(value);
    } else setChanging(false);
  };

  const clear = async () => {
    setError(null);
    const refused = await onClear();
    if (refused !== null) setError(refused);
    else setChanging(false);
  };

  const button = "shrink-0 h-9 px-3 rounded-md border border-[var(--line-strong)] text-[13px] text-white hover:bg-white/5";

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        {editing ? (
          <>
            {multiline ? (
              <textarea
                ref={inputRef}
                rows={4}
                autoComplete="off"
                spellCheck={false}
                aria-label={label}
                aria-invalid={error ? true : undefined}
                value={draft}
                onChange={e => {
                  setDraft(e.target.value);
                  setError(null);
                }}
                onBlur={() => void commit()}
                // A password field cannot be copied or cut while hidden; neither can these dots.
                onCopy={e => masked && !revealed && e.preventDefault()}
                onCut={e => masked && !revealed && e.preventDefault()}
                // A textarea has no password type: the same dots, in WebView2's Chromium.
                style={masked && !revealed ? ({ WebkitTextSecurity: "disc" } as CSSProperties) : undefined}
                className={`w-[260px] px-3 py-2 rounded-md bg-[var(--bg-raised)] border text-[13px] font-mono text-white resize-y focus:outline-none ${
                  error ? "border-[var(--err)]" : "border-[var(--line-strong)] focus:border-[var(--accent)]"
                }`}
              />
            ) : (
              <input
                ref={inputRef}
                type={masked && !revealed ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                aria-label={label}
                aria-invalid={error ? true : undefined}
                value={draft}
                onChange={e => {
                  setDraft(e.target.value);
                  setError(null);
                }}
                onBlur={() => void commit()}
                onKeyDown={e => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                className={`w-[220px] h-9 px-3 rounded-md bg-[var(--bg-raised)] border text-[13px] text-white focus:outline-none ${
                  error ? "border-[var(--err)]" : "border-[var(--line-strong)] focus:border-[var(--accent)]"
                }`}
              />
            )}
            {masked && (
              <button
                type="button"
                aria-label={revealed ? texts.hideLabel : texts.showLabel}
                title={revealed ? texts.hideLabel : texts.showLabel}
                // Keeps the field focused, so showing the text does not send it.
                onMouseDown={e => e.preventDefault()}
                onClick={() => setRevealed(r => !r)}
                className="shrink-0 h-9 w-9 rounded-md border border-[var(--line-strong)] text-gray-300 flex items-center justify-center hover:bg-white/5 hover:text-white"
              >
                {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            )}
          </>
        ) : (
          <>
            {state === "unreadable" ? (
              <span className="max-w-[260px] text-right text-[12.5px] font-semibold text-[var(--warn)]">{texts.unreadable}</span>
            ) : (
              <span className="max-w-[260px] truncate text-[13px] text-[var(--text-menu)]" title={shown}>
                {shown}
              </span>
            )}
            <button type="button" onClick={() => setChanging(true)} className={button}>
              {texts.change}
            </button>
            <button type="button" onClick={() => void clear()} className={button}>
              {texts.clear}
            </button>
          </>
        )}
      </div>
      {warning && <div className="max-w-[260px] text-right text-[12px] font-semibold text-[var(--warn)]">{warning}</div>}
      {error && (
        <div role="alert" className="max-w-[260px] text-right text-[12px] text-[var(--err-text)]">
          {error}
        </div>
      )}
    </div>
  );
}

export function PathControl({
  label,
  value,
  buttonLabel,
  disabled,
  onPick
}: Base & { value: string; buttonLabel: string; onPick: () => void }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <input
        type="text"
        readOnly
        aria-label={label}
        value={value}
        title={value}
        disabled={disabled}
        className={`w-[240px] h-9 px-3 rounded-md bg-[var(--bg-raised)] border border-[var(--line-strong)] text-[12.5px] text-gray-300 truncate ${
          disabled ? "opacity-40" : ""
        }`}
      />
      <button
        type="button"
        aria-disabled={disabled || undefined}
        disabled={disabled}
        onClick={onPick}
        className={`shrink-0 h-9 px-3 rounded-md border border-[var(--line-strong)] text-[13px] text-white flex items-center gap-1.5 ${
          disabled ? "opacity-40 cursor-not-allowed" : "hover:bg-white/5"
        }`}
      >
        <FolderOpen size={14} />
        {buttonLabel}
      </button>
    </div>
  );
}

/**
 * A file Rust picks in its own dialog (the UI never sends a path): shows the stored path, or a
 * placeholder when none is chosen.
 */
export function FileControl({
  label,
  value,
  placeholder,
  chooseLabel,
  clearLabel,
  disabled,
  onPick,
  onClear
}: Base & {
  value: string | null;
  placeholder: string;
  chooseLabel: string;
  clearLabel: string;
  onPick: () => void;
  onClear: () => void;
}) {
  const shown = value ?? placeholder;
  return (
    <div className="flex items-center gap-2 min-w-0">
      <input
        type="text"
        readOnly
        aria-label={label}
        value={shown}
        title={shown}
        disabled={disabled}
        className={`w-[220px] h-9 px-3 rounded-md bg-[var(--bg-raised)] border border-[var(--line-strong)] text-[12.5px] truncate ${
          value ? "text-gray-300" : "text-[var(--text-muted)] italic"
        } ${disabled ? "opacity-40" : ""}`}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={onPick}
        className="shrink-0 h-9 px-3 rounded-md border border-[var(--line-strong)] text-[13px] text-white flex items-center gap-1.5 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <FileText size={14} />
        {chooseLabel}
      </button>
      <button
        type="button"
        aria-label={clearLabel}
        title={clearLabel}
        disabled={disabled || value === null}
        onClick={onClear}
        className="shrink-0 h-9 w-9 rounded-md border border-[var(--line-strong)] text-gray-300 flex items-center justify-center hover:bg-white/5 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <X size={15} />
      </button>
    </div>
  );
}

/** A checkbox list; reports the whole new list, in the options' order. */
export function MultiSelectControl({
  label,
  options,
  value,
  disabled,
  onChange
}: Base & { options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-x-4 gap-y-1.5 w-[340px]">
      {options.map(o => {
        const on = value.includes(o.value);
        return (
          <label key={o.value} className={`flex items-center gap-2 text-[13px] text-[var(--text-menu)] ${disabled ? "opacity-40" : "cursor-pointer"}`}>
            <input
              type="checkbox"
              checked={on}
              disabled={disabled}
              onChange={() =>
                onChange(options.map(x => x.value).filter(v => (v === o.value ? !on : value.includes(v))))
              }
              className="accent-[var(--accent)] w-4 h-4"
            />
            {o.label}
          </label>
        );
      })}
    </div>
  );
}
