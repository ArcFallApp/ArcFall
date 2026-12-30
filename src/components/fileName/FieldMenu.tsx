import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../hooks/useI18n";
import { FIELDS, GROUPS, type FieldDef } from "../../features/fileName/fields";
import { SEP_TEXT } from "../../features/fileName/exampleName";
import { sepKeySchema, type Section, type SepKey } from "../../lib/ipc/types";

// The file-name box's search menu: the fields by group, then the separators. Typing filters by
// name and code; a click or Enter picks (the box keeps the menu open), arrows move, Tab closes (Escape and outside clicks: the box).

type Item = { section: Section; name: string; code: string; group: string };

const SEPS: SepKey[] = sepKeySchema.options;

/** The yt-dlp code the menu shows beside a field. */
export const fieldCode = (def: FieldDef): string => `%(${def.expr.split(",")[0]})s`;

/** A separator's shown text: its value, with the spaces kept visible. */
export const sepShown = (sep: SepKey): string => SEP_TEXT[sep];

export function FieldMenu({
  query,
  onPick,
  onClose,
  noSlash = false,
  noSeps = false,
  id,
  onActiveId
}: {
  /** The listbox's id; its options are `${id}-${index}`. */
  id: string;
  /** The active option's id, for the search input's aria-activedescendant. */
  onActiveId: (optionId: string | undefined) => void;
  query: string;
  onPick: (section: Section) => void;
  onClose: () => void;
  /** Five folder levels are used: a slash would be dropped, so it is not offered. */
  noSlash?: boolean;
  /** The hand-written template: separators are typed, so only the fields are offered. */
  noSeps?: boolean;
}) {
  const { t } = useI18n();

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = (i: Item) => !q || i.name.toLowerCase().includes(q) || i.code.toLowerCase().includes(q);
    const fieldGroups = GROUPS.map(g => ({
      group: g,
      items: FIELDS.filter(d => d.group === g)
        .map<Item>(d => ({ section: { kind: "field", field: d.key }, name: t(`fileName.field.${d.key}`), code: fieldCode(d), group: g }))
        .filter(hit)
    }));
    const seps = {
      group: "sep",
      items: SEPS.filter(sep => !(noSlash && sep === "slash")).map<Item>(sep => ({ section: { kind: "sep", sep }, name: t(`fileName.sep.${sep}`), code: sepShown(sep), group: "sep" })).filter(hit)
    };
    return [...fieldGroups, ...(noSeps ? [] : [seps])].filter(g => g.items.length > 0);
  }, [query, t, noSlash, noSeps]);

  const flat = useMemo(() => groups.flatMap(g => g.items), [groups]);
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    onActiveId(flat[active] ? `${id}-${active}` : undefined);
  }, [active, flat, id, onActiveId]);
  useEffect(() => () => onActiveId(undefined), [onActiveId]);

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const state = useRef({ flat, active, onPick, onClose });
  state.current = { flat, active, onPick, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Only keys typed in the search input (the menu's parent holds both): a dialog above, or
      // another input, keeps its own Enter and arrows.
      const home = list.current?.parentElement;
      if (e.defaultPrevented || !home || !(e.target instanceof Node) || !home.contains(e.target)) return;
      const { flat, active, onPick, onClose } = state.current;
      if (e.key === "Tab") onClose();
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (flat.length === 0) return;
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((active + step + flat.length) % flat.length);
      } else if (e.key === "Enter") {
        const item = flat[active];
        if (!item) return;
        e.preventDefault();
        onPick(item.section);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  let index = -1;
  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label={t("fileName.menu")}
      className="absolute left-0 top-full mt-1 z-30 w-[300px] max-h-[280px] overflow-y-auto rounded-[6px] border border-[var(--line-strong)] bg-[var(--bg-raised)] py-1 shadow-lg"
    >
      {groups.map(g => (
        <div key={g.group} role="group" aria-label={t(`fileName.group.${g.group}`)}>
          <div className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide" style={{ color: `var(--group-${g.group})` }}>
            {t(`fileName.group.${g.group}`)}
          </div>
          {g.items.map(item => {
            index += 1;
            const i = index;
            const on = i === active;
            return (
              <div
                key={`${g.group}-${item.code}-${item.name}`}
                id={`${id}-${i}`}
                role="option"
                aria-selected={on}
                data-index={i}
                data-name={item.name}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => onPick(item.section)}
                className={`flex items-center justify-between gap-3 px-2.5 py-1 text-[12px] cursor-pointer ${
                  on ? "bg-[rgb(var(--accent-rgb)/0.14)] text-white" : "text-gray-200"
                }`}
              >
                <span className="truncate">{item.name}</span>
                <span className="shrink-0 font-mono text-[11px] text-gray-500 whitespace-pre">{item.code}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
