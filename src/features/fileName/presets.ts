// The file-name box's ready-made presets, the same file Rust's tests read (src-tauri/src/settings/file_name.rs).
import { z } from "zod";
import { sectionSchema, type Section } from "../../lib/ipc/types";
import table from "./presets.json";
import { translations } from "../../i18n/translations";

export const presetKeySchema = z.enum(["simple", "titleId", "byChannel", "playlist", "music", "series"]);
export type PresetKey = z.infer<typeof presetKeySchema>;
export type Preset = { key: PresetKey; fileName: Section[] };

export const PRESETS: Preset[] = z.array(z.object({ key: presetKeySchema, fileName: z.array(sectionSchema) })).parse(table);

/** A list as text for comparing: mods in key order, those switched off or unset left out, and a
 * field with none written without `mods`. */
const canonical = (fileName: Section[]): string =>
  JSON.stringify(
    fileName.map(s => {
      if (s.kind === "text") return { kind: s.kind, text: s.text };
      if (s.kind === "sep") return { kind: s.kind, sep: s.sep };
      const mods = Object.entries(s.mods ?? {})
        .filter(([, v]) => v !== undefined && v !== null && v !== false)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return mods.length ? { kind: s.kind, field: s.field, mods: Object.fromEntries(mods) } : { kind: s.kind, field: s.field };
    })
  );

/** The word for a season in presets.json; the menu writes it in the interface's language. */
const SEASON = "Season ";

/** The presets with the season written as `season` ("Sezon "). */
export const localizedPresets = (season: string): Preset[] =>
  PRESETS.map(p => ({
    ...p,
    fileName: p.fileName.map(s => (s.kind === "text" && s.text === SEASON ? { ...s, text: season } : s))
  }));

// A preset picked in one language still reads as that preset in another.
const PRESET_TEXT = Object.values(translations).flatMap(dict =>
  localizedPresets(dict["fileName.preset.seasonText"] ?? SEASON).map(p => [p.key, canonical(p.fileName)] as const)
);

/** The preset whose list this is, field for field and mod for mod; null for any other list. */
export const presetKeyOf = (fileName: Section[]): PresetKey | null => {
  const text = canonical(fileName);
  return PRESET_TEXT.find(([, t]) => t === text)?.[0] ?? null;
};
