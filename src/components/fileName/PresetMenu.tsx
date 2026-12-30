import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { useEscapeToClose } from "../../hooks/useSettingsLayer";
import {
  exampleFileName,
  type NamingSettings,
} from "../../features/fileName/exampleName";
import {
  localizedPresets,
  presetKeyOf,
  type Preset,
  type PresetKey,
} from "../../features/fileName/presets";
import type { Section } from "../../lib/ipc/types";

/** Presets with a line on what they fall back to. */
const NOTED: PresetKey[] = ["series"];

// The file-name box's "Presets" menu, beside `</>`: a preset replaces the whole pill list. A list
// that is no preset (the user's own) or a saved hand-written template is not dropped without an
// inline confirmation; the template goes in the same save as the preset's pills.

export function PresetMenu({
  settings,
  sep,
  onPick,
}: {
  settings: NamingSettings;
  sep: "\\" | "/";
  onPick: (patch: { fileName: Section[]; customTemplate?: null }) => void;
}) {
  const { t } = useI18n();
  const PRESETS = useMemo(() => localizedPresets(t("fileName.preset.seasonText")), [t]);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<Preset | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const yes = useRef<HTMLButtonElement>(null);
  const custom = settings.customTemplate != null;
  const current = custom ? null : presetKeyOf(settings.fileName);
  const ownList = !custom && current === null;

  const close = (focusButton: boolean) => {
    setOpen(false);
    setAsking(null);
    if (focusButton) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Escape closes the menu and nothing else, wherever focus is (a click on its note leaves it on
  // the page): the capture-phase listener runs before the settings window's and the folder window's.
  useEscapeToClose(open, () => close(true));
  useEffect(() => {
    if (asking) yes.current?.focus();
  }, [asking]);

  const apply = (p: Preset) => {
    close(true);
    onPick(
      custom
        ? { fileName: p.fileName, customTemplate: null }
        : { fileName: p.fileName },
    );
  };
  const pick = (p: Preset) => {
    if (!custom && p.key === current) return close(true);
    if (custom || ownList) setAsking(p);
    else apply(p);
  };

  // The item to focus once the menu is drawn.
  const [focusAt, setFocusAt] = useState<number | null>(null);
  useEffect(() => {
    if (!open || focusAt === null) return;
    items.current[focusAt]?.focus();
    setFocusAt(null);
  }, [open, focusAt]);
  const openAt = (index: number) => {
    setOpen(true);
    setFocusAt(Math.max(0, index));
  };
  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    openAt(e.key === "ArrowDown" ? 0 : PRESETS.length - 1);
  };
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === "Tab") return close(false);
    const at = items.current.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (at < 0) return;
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: PRESETS.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    items.current[(to + PRESETS.length) % PRESETS.length]?.focus();
  };

  const confirmText = asking
    ? t(
        custom
          ? "fileName.backToPillsConfirm"
          : "fileName.presetReplaceConfirm",
      )
    : "";

  return (
    <div ref={wrap} className="relative">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() =>
          open
            ? close(false)
            : openAt(PRESETS.findIndex((p) => p.key === current))
        }
        onKeyDown={onButtonKey}
        className={`h-6 px-2 rounded-[4px] flex items-center gap-1 text-[11.5px] transition-colors ${
          open
            ? "bg-white/5 text-white"
            : "text-gray-400 hover:text-white hover:bg-white/5"
        }`}
      >
        {t("fileName.presets")}
        <ChevronDown size={12} aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={t("fileName.presets")}
          onKeyDown={onMenuKey}
          className="absolute right-0 top-full mt-1 z-30 w-[360px] max-w-[calc(100vw-2rem)] rounded-[6px] border border-[var(--line-strong)] bg-[var(--bg-raised)] py-1 shadow-lg"
        >
          {PRESETS.map((p, i) => {
            const example = exampleFileName(
              { ...settings, fileName: p.fileName, customTemplate: null },
              sep,
            );
            return (
              <button
                key={p.key}
                ref={(el) => (items.current[i] = el)}
                type="button"
                role="menuitemradio"
                aria-checked={p.key === current}
                tabIndex={-1}
                onClick={() => pick(p)}
                className={`w-full flex items-start gap-2 px-3 py-1.5 text-left outline-none hover:bg-white/5 focus:bg-white/5 ${
                  asking?.key === p.key ? "bg-white/5" : ""
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-medium text-gray-100">
                    {t(`fileName.preset.${p.key}`)}
                  </span>
                  <span className="block truncate text-[11px] text-gray-400" title={example}>
                    {example}
                  </span>
                  {NOTED.includes(p.key) && (
                    <span className="block text-[10.5px] text-gray-500">{t(`fileName.presetNote.${p.key}`)}</span>
                  )}
                </span>
                {p.key === current && (
                  <Check
                    size={13}
                    className="mt-0.5 shrink-0 text-[var(--accent)]"
                    aria-hidden
                  />
                )}
              </button>
            );
          })}
          <div className="mx-3 my-1 border-t border-[var(--line)]" />
          {/* Always there: a live region added together with its text is often not read. */}
          <div
            role="status"
            aria-live="polite"
            className={
              asking
                ? "px-3 pt-1 text-[12px] text-[var(--warn-soft)]"
                : "sr-only"
            }
          >
            {confirmText}
          </div>
          {asking ? (
            <div className="flex items-center justify-end gap-1.5 px-3 py-1">
              <button
                ref={yes}
                type="button"
                onClick={() => apply(asking)}
                className="h-6 px-2 rounded-[4px] text-[12px] bg-[var(--err-fill)] text-white hover:brightness-110"
              >
                {t(
                  custom
                    ? "fileName.backToPillsYes"
                    : "fileName.presetReplaceYes",
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  const at = PRESETS.indexOf(asking);
                  setAsking(null);
                  items.current[at]?.focus();
                }}
                className="h-6 px-2 rounded-[4px] text-[12px] text-gray-300 hover:text-white"
              >
                {t("fileName.cancel")}
              </button>
            </div>
          ) : (
            <div className="px-3 py-1 text-[11px] text-gray-500">
              {t("fileName.presetsNote")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
