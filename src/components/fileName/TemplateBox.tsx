import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { Folder, GripVertical, Lock, X } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { fieldByKey } from "../../features/fileName/fields";
import { folderLevelsUsed, MAX_FOLDER_LEVELS, MAX_SECTIONS } from "../../features/fileName/exampleName";
import { FieldMenu, sepShown } from "./FieldMenu";
import { useDismiss } from "./SectionBubble";
import type { Section } from "../../lib/ipc/types";

// The file-name box (the file template): the sections as pills (drag to reorder, cross to
// remove, click to open the bubble), a locked extension, and a search input with the field menu.
// It only reports the new list; Rust stores and checks it.

/** A section's pill colour group. */
const groupOf = (s: Section): string => (s.kind !== "field" ? "sep" : (fieldByKey(s.field)?.group ?? "general"));

const pillStyle = (group: string) => ({
  backgroundColor: `rgb(var(--group-${group}-rgb) / 0.15)`,
  borderColor: `rgb(var(--group-${group}-rgb) / 0.2)`
});

export function TemplateBox({
  sections,
  onChange,
  openIndex,
  onOpen,
  bubble
}: {
  sections: Section[];
  onChange: (sections: Section[]) => void;
  openIndex: number | null;
  onOpen: (index: number | null) => void;
  /** The open pill's bubble, drawn inside the pill so it sits over it. */
  bubble?: (index: number) => ReactNode;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const searchWrap = useRef<HTMLDivElement>(null);
  const dragFrom = useRef<number | null>(null);
  const self = useRef<HTMLDivElement>(null);
  // A pill moved with the keyboard: where its button takes the focus back once the list returns.
  const focusAt = useRef<number | null>(null);
  useEffect(() => {
    const at = focusAt.current;
    if (at === null) return;
    focusAt.current = null;
    self.current?.querySelector<HTMLElement>(`[data-testid="file-name-pill-${at}"] button`)?.focus();
  }, [sections]);
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setQuery("");
  }, []);
  useDismiss(searchWrap, menuOpen, closeMenu);

  const fieldCount = sections.filter(s => s.kind === "field").length;
  const labelOf = (s: Section) => (s.kind === "text" ? `${t("fileName.sep.text")} ${s.text}` : s.kind === "sep" ? t(`fileName.sep.${s.sep}`) : t(`fileName.field.${s.field}`));

  const remove = (i: number) => {
    onOpen(null);
    onChange(sections.filter((_, j) => j !== i));
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, i: number) => {
    dragFrom.current = i;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(i));
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>, to: number) => {
    e.preventDefault();
    // Only a pill dragged in this box moves: dropped text ("3") names no pill.
    const from = dragFrom.current;
    dragFrom.current = null;
    if (from === null || from === to || from >= sections.length) return;
    const next = [...sections];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onOpen(null);
    onChange(next);
  };

  /** Alt+Left/Right on a pill's button: the keyboard's drag, one place at a time. */
  const handleMoveKey = (e: KeyboardEvent, i: number) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const to = e.key === "ArrowLeft" ? i - 1 : i + 1;
    if (to < 0 || to >= sections.length) return;
    const next = [...sections];
    [next[i], next[to]] = [next[to], next[i]];
    focusAt.current = to;
    onOpen(null);
    onChange(next);
  };

  // Rust keeps forty sections; a forty-first would vanish on save.
  const full = sections.length >= MAX_SECTIONS;
  const pick = (picked: Section) => {
    // A new date comes with the first format, so its bubble shows what is written.
    const section: Section =
      picked.kind === "field" && fieldByKey(picked.field)?.type === "date" ? { ...picked, mods: { dateFormat: "ymd-dash" } } : picked;
    onChange([...sections, section]);
    setQuery("");
  };

  return (
    <div
      ref={self}
      data-testid="file-name-box"
      className="flex flex-wrap items-center gap-1.5 min-h-[36px] px-2 py-1.5 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)]"
    >
      {sections.map((s, i) => {
        const label = labelOf(s);
        const group = groupOf(s);
        const removable = s.kind !== "field" || fieldCount > 1;
        const open = openIndex === i;
        return (
          <div
            key={`${i}-${s.kind !== "field" ? "sep" : s.field}`}
            data-testid={`file-name-pill-${i}`}
            draggable={!open}
            onDragStart={e => handleDragStart(e, i)}
            onDragEnd={() => (dragFrom.current = null)}
            onDragOver={e => e.preventDefault()}
            onDrop={e => handleDrop(e, i)}
            title={open ? undefined : t("fileName.dragHint")}
            style={pillStyle(group)}
            className={`group relative inline-flex items-center gap-1 h-[22px] px-1.5 py-0.5 rounded-[4px] border text-[11px] font-medium text-gray-100 cursor-grab active:cursor-grabbing ${
              open ? "ring-1 ring-[var(--accent)]" : ""
            }`}
          >
            <GripVertical size={11} className="shrink-0 opacity-60" style={{ color: `var(--group-${group})` }} aria-hidden />
            {s.kind === "field" && s.mods?.folder && (
              <Folder size={11} data-testid="file-name-folder-mark" className="shrink-0" style={{ color: `var(--group-${group})` }} aria-hidden />
            )}
            <button
              type="button"
              aria-label={label}
              aria-expanded={open}
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
              onClick={() => onOpen(open ? null : i)}
              onKeyDown={e => handleMoveKey(e, i)}
              className="hover:text-white whitespace-pre"
            >
              {s.kind === "text" ? s.text : s.kind === "sep" ? (s.sep === "space" ? label : sepShown(s.sep)) : label}
            </button>
            {removable && (
              <button
                type="button"
                aria-label={`${t("fileName.removePart")} ${label}`}
                onClick={() => remove(i)}
                className={`text-gray-400 hover:text-white transition-opacity ${open ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
              >
                <X size={11} />
              </button>
            )}
            {open && bubble?.(i)}
          </div>
        );
      })}
      <div
        data-testid="file-name-extension"
        draggable={false}
        style={pillStyle("sep")}
        className="inline-flex items-center gap-1 h-[22px] px-1.5 py-0.5 rounded-[4px] border text-[11px] font-medium text-gray-400 cursor-default"
      >
        <Lock size={10} aria-hidden />
        {t("fileName.extension")}
      </div>
      <div ref={searchWrap} className="relative flex-1 min-w-[120px]">
        <input
          type="text"
          value={query}
          disabled={full}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={menuOpen && !full}
          aria-controls={menuOpen && !full ? menuId : undefined}
          aria-activedescendant={menuOpen && !full ? activeId : undefined}
          placeholder={t(full ? "fileName.sectionsFull" : "fileName.search")}
          aria-label={t("fileName.search")}
          onFocus={() => {
            // Tab from an open bubble: the menu takes its place (one popup at a time).
            if (openIndex !== null) onOpen(null);
            setMenuOpen(true);
          }}
          onMouseDown={() => setMenuOpen(true)}
          onChange={e => {
            setQuery(e.target.value);
            setMenuOpen(true);
          }}
          className="w-full h-[22px] bg-transparent text-[12px] text-gray-100 placeholder:text-gray-500 outline-none disabled:cursor-default"
        />
        {menuOpen && !full && <FieldMenu id={menuId} onActiveId={setActiveId} query={query} onPick={pick} onClose={closeMenu} noSlash={folderLevelsUsed(sections) >= MAX_FOLDER_LEVELS} />}
      </div>
    </div>
  );
}
