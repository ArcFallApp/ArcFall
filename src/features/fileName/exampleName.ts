// The example file name the editor shows: the same rules as Rust's build_output_template
// (src-tauri/src/download/output_template.rs) and normalize_sections (settings/file_name.rs),
// applied to the field table's sample values instead of yt-dlp's. Both sides are checked
// against naming-fixtures.json.
import type { DateFormatKey, Mods, ProfileSettings, Section, SepKey } from "../../lib/ipc/types";
import { fieldByKey, type FieldDef } from "./fields";

export type NamingSettings = Pick<ProfileSettings, "fileName" | "customTemplate" | "audioOnly" | "audioFormat" | "remuxVideo" | "recodeVideo">;

export const MAX_FOLDER_LEVELS = 5;
export const MAX_SECTIONS = 40;

/** Folder levels in use: folder fields and slashes share the limit (Rust normalize_sections). */
export const folderLevelsUsed = (sections: Section[]): number =>
  sections.filter(s => (s.kind === "field" && !!s.mods?.folder) || (s.kind === "sep" && s.sep === "slash")).length;
const MAX_LENGTH = { min: 1, max: 500 };
const PADDING = { min: 1, max: 10 };

/** The preset separator texts (Rust SepKey::text), in the menu's order. */
export const SEP_TEXT: Record<SepKey, string> = {
  dash: " - ",
  underscore: "_",
  dot: ".",
  slash: "/",
  space: " ",
  bracketOpen: " [",
  bracketClose: "] ",
  parenOpen: " (",
  parenClose: ") "
};

/** The nine date formats (Rust DateFormatKey::strftime, without the comma escape), in order. */
export const DATE_FORMATS: { key: DateFormatKey; strftime: string }[] = [
  { key: "ymd-dash", strftime: "%Y-%m-%d" },
  { key: "ymd", strftime: "%Y%m%d" },
  { key: "dmy-slash", strftime: "%d/%m/%Y" },
  { key: "mdy-dash", strftime: "%m-%d-%Y" },
  { key: "month-d-y", strftime: "%B %d, %Y" },
  { key: "y", strftime: "%Y" },
  { key: "y-slash-m", strftime: "%Y/%m" },
  { key: "dmy-dot", strftime: "%d.%m.%Y" },
  { key: "y-dash-m", strftime: "%Y-%m" }
];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A `YYYYMMDD` date (the sample upload date by default) in one of the nine formats. */
export const formatSampleDate = (key: DateFormatKey, yyyymmdd = "20091025"): string => {
  const y = yyyymmdd.slice(0, 4);
  const m = yyyymmdd.slice(4, 6);
  const d = yyyymmdd.slice(6, 8);
  const strftime = (DATE_FORMATS.find(f => f.key === key) ?? DATE_FORMATS[0]).strftime;
  return strftime.replace(/%[YmdB]/g, c => ({ "%Y": y, "%m": m, "%d": d, "%B": MONTHS[Number(m) - 1] ?? m })[c] ?? c);
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A `YYYYMMDD` date in a custom strftime text (the codes Rust's check_custom_date allows; the
 * time of day is midnight). */
export const strftimeSample = (format: string, yyyymmdd = "20091025"): string => {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay();
  const yday = Math.round((date.getTime() - Date.UTC(y, 0, 1)) / 86400000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const week = (first: number) => Math.floor((yday + 7 - ((day - first + 7) % 7)) / 7);
  const codes: Record<string, string> = {
    a: DAYS[day].slice(0, 3),
    A: DAYS[day],
    b: MONTHS[m - 1].slice(0, 3),
    B: MONTHS[m - 1],
    d: pad(d),
    H: "00",
    I: "12",
    j: pad(yday + 1, 3),
    m: pad(m),
    M: "00",
    p: "AM",
    S: "00",
    U: pad(week(0)),
    W: pad(week(1)),
    y: pad(y % 100),
    Y: String(y)
  };
  return format.replace(/%(.)/g, (all, c: string) => codes[c] ?? all);
};

// ---- normalizeSections (Rust normalize_sections) --------------------------------------------

/** Written plainly (yt-dlp writes NA when it is missing); a list is too. */
export const isPlain = (key: string): boolean => {
  const def = fieldByKey(key);
  return !!def && (def.required || def.type === "list");
};

const inRange = (n: number | undefined, r: { min: number; max: number }) => (n !== undefined && n >= r.min && n <= r.max ? n : undefined);

/** Written as a plain field: one itself, or one with no default text falling back to a plain field
 * (Rust written_plainly). */
export const writtenPlainly = (key: string, mods: Mods | undefined): boolean =>
  isPlain(key) || (!mods?.defaultText && !!mods?.altField && isPlain(mods.altField));

/** Never left out of a name: written plainly, with a default text, or falling back to a field
 * written plainly (Rust always_written). */
export const alwaysWritten = (key: string, mods: Mods | undefined): boolean =>
  isPlain(key) || !!mods?.defaultText || (!!mods?.altField && isPlain(mods.altField));

/** The fields a fallback field can be for `def`: the same type and, for numbers, the same
 * int/float (Rust settle_mods). */
export const isFallbackFor = (def: FieldDef, alt: FieldDef): boolean =>
  alt.type === def.type && alt.key !== def.key && !!alt.float === !!def.float;

/** The mods a field of this type can carry (Rust settle_mods); defaults are left out. The texts'
 * own check is Rust's (fileNameCheck); here they are only trimmed. */
const settleMods = (def: FieldDef, m: Mods): Mods => {
  const out: Mods = {};
  const maxLength = inRange(m.maxLength, MAX_LENGTH);
  const defaultText = m.defaultText?.trim();
  if (defaultText) out.defaultText = defaultText;
  const alt = m.altField ? fieldByKey(m.altField) : undefined;
  if (alt && isFallbackFor(def, alt)) out.altField = alt.key;
  switch (def.type) {
    case "date": {
      if (m.dateFormat) out.dateFormat = m.dateFormat;
      const customDate = m.customDate?.trim();
      if (customDate) out.customDate = customDate;
      break;
    }
    case "numeric": {
      const padding = inRange(m.padding, PADDING);
      if (padding !== undefined) out.padding = padding;
      break;
    }
    case "string":
      if (maxLength !== undefined) out.maxLength = maxLength;
      if (m.sanitize) out.sanitize = true;
      if (m.sanitize && m.asciiOnly) out.asciiOnly = true;
      break;
    case "list":
      if (maxLength !== undefined) out.maxLength = maxLength;
      // Never a folder (yt-dlp's --replace-in-metadata leaves lists alone).
      return out;
    default:
      break;
  }
  if (m.folder) out.folder = true;
  return out;
};

const fieldSection = (field: string, mods: Mods): Section =>
  Object.keys(mods).length ? { kind: "field", field, mods } : { kind: "field", field };

const isFolder = (s: Section) => s.kind === "field" && !!s.mods?.folder;
const isNameField = (s: Section) => s.kind === "field" && !isFolder(s);
const isSlash = (s: Section) => s.kind === "sep" && s.sep === "slash";
const TITLE: Section[] = [{ kind: "field", field: "title" }];

export const normalizeSections = (raw: Section[]): Section[] => {
  let list: Section[] = [];
  for (const s of raw) {
    if (list.length >= MAX_SECTIONS) break;
    if (s.kind === "sep") list.push(s);
    // Kept with its spaces; only spaces is empty (Rust check_sep_text, which also refuses texts).
    else if (s.kind === "text") {
      if (s.text.trim()) list.push(s);
    } else {
      const def = fieldByKey(s.field);
      if (def) list.push(fieldSection(def.key, settleMods(def, s.mods ?? {})));
    }
  }

  // A slash is kept only with an always-written name part before it; one with no name part after
  // it waits (withoutDanglingSlashes skips it).
  const kept: Section[] = [];
  let plainBefore = false;
  list.forEach(s => {
    if (isSlash(s)) {
      if (plainBefore) {
        kept.push(s);
        plainBefore = false;
      }
      return;
    }
    // A list does not count: `--replace-in-metadata` cannot guard a list value (".."). Nor does
    // Quality: an audio download never writes it, default text or not.
    const type = s.kind === "field" ? fieldByKey(s.field)?.type : undefined;
    if (s.kind === "field" && !isFolder(s) && alwaysWritten(s.field, s.mods) && type !== "list" && type !== "quality") plainBefore = true;
    kept.push(s);
  });

  let levels = 0;
  list = [];
  for (const s of kept) {
    if (s.kind === "field" && s.mods?.folder) {
      if (levels < MAX_FOLDER_LEVELS) levels += 1;
      else {
        const { folder: _, ...rest } = s.mods;
        list.push(fieldSection(s.field, rest));
        continue;
      }
    }
    if (isSlash(s)) {
      if (levels >= MAX_FOLDER_LEVELS) continue;
      levels += 1;
    }
    list.push(s);
  }
  // Two dots in a row would write ".." (yt-dlp's traversal check refuses the template).
  list = list.filter((s, i) => !(isDot(s) && i > 0 && isDot(list[i - 1])));

  return list.some(s => s.kind === "field") ? list : TITLE;
};

const isDot = (s: Section) => s.kind === "sep" && s.sep === "dot";

/** Rust without_dangling_slashes: a slash with no name part after it is not written. */
export const withoutDanglingSlashes = (list: Section[]): Section[] =>
  list.filter((s, i) => !isSlash(s) || list.slice(i + 1).some(isNameField));

// ---- yt-dlp's value text ----------------------------------------------------------------------

/** yt-dlp's ACCENT_CHARS. */
const ACCENTS: Record<string, string> = (() => {
  const from = [..."ÂÃÄÀÁÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖŐØŒÙÚÛÜŰÝÞßàáâãäåæçèéêëìíîïðñòóôõöőøœùúûüűýþÿ"];
  const to = [..."AAAAAA", "AE", ..."CEEEEIIIIDNOOOOOOO", "OE", ..."UUUUUY", "TH", "ss", ..."aaaaaa", "ae", ..."ceeeeiiiionooooooo", "oe", ..."uuuuuy", "th", "y"];
  return Object.fromEntries(from.map((c, i) => [c, to[i]]));
})();

/** yt-dlp's sanitize_filename (utils/_utils.py) with its default is_id: substitutes are marked
 * with \0 so those at the ends (and the spaces, "_" and "-" next to them) can be dropped. */
const sanitize = (text: string, restricted: boolean): string => {
  if (text === "") return "";
  const insane = (c: string): string => {
    const code = c.codePointAt(0)!;
    if (restricted && ACCENTS[c]) return ACCENTS[c];
    if (!restricted && c === "\n") return "\0 ";
    if (!restricted && '"*:<>?|/\\'.includes(c)) return c === "/" ? "\u29f8" : c === "\\" ? "\u29f9" : String.fromCodePoint(code + 0xfee0);
    if (c === "?" || code < 32 || code === 127) return "";
    if (c === '"') return restricted ? "" : "'";
    if (c === ":") return restricted ? "\0_\0-" : "\0 \0-";
    if ("\\/|*<>".includes(c)) return "\0_";
    if (restricted && ("!&'()[]{}$;`^,#".includes(c) || /\s/.test(c) || code > 127)) return /^[\p{C}\p{M}]$/u.test(c) ? "" : "\0_";
    return c;
  };
  let s = restricted ? text.normalize("NFKC") : text;
  s = s.replace(/[0-9]+(?::[0-9]+)+/g, m => m.replaceAll(":", "_"));
  let out = [...s].map(insane).join("");
  out = out.replace(/(\0.)(?:(?=\1)..)+/g, "$1");
  out = out.replace(/^\0.(?:\0.|[ _-])*|(?:\0.|[ _-])*\0.$/g, "");
  return out.replaceAll("\0", "") || "_";
};

/** The field's sample value, as its format writes it (date format, padding, quality's "p"). */
const sampleValue = (def: FieldDef, mods: Mods, title: string): string => {
  const sample = def.key === "title" ? title : def.sample;
  switch (def.type) {
    case "date":
      return mods.customDate ? strftimeSample(mods.customDate, sample) : formatSampleDate(mods.dateFormat ?? "ymd-dash", sample);
    case "numeric":
      if (!mods.padding) return sample;
      return (def.float ? String(Math.round(Number(sample))) : sample).padStart(mods.padding, "0");
    case "quality":
      return `${sample}p`;
    case "string":
    case "list":
      return mods.maxLength ? [...sample].slice(0, mods.maxLength).join("") : sample;
    default:
      return sample;
  }
};

const restrictedOf = (def: FieldDef, mods: Mods) => def.type === "string" && !!mods.sanitize && !!mods.asciiOnly;

/** A plain field's text (Rust plain_text): `#S` sanitizes before the length cut. */
const plainText = (def: FieldDef, mods: Mods, title: string): string => {
  if (restrictedOf(def, mods)) {
    const cut = sanitize(def.key === "title" ? title : def.sample, true);
    return mods.maxLength ? [...cut].slice(0, mods.maxLength).join("") : cut;
  }
  return sanitize(sampleValue(def, mods, title), false);
};

/** A conditional field's text with the separators it carries (Rust conditional_text). */
const conditionalText = (def: FieldDef, mods: Mods, pre: string, suf: string, title: string): string =>
  sanitize(`${pre}${sampleValue(def, mods, title)}${suf}`, restrictedOf(def, mods));

// ---- exampleFileName (Rust build_output_template) -------------------------------------------

type Item = { sep: SepKey } | { text: string } | { def: FieldDef; mods: Mods; label: string };

/** Rust bind_texts: a text right before a field is that field's label; any other text stays. */
const bindTexts = (sections: Section[]): (Section | { kind: "bound"; field: string; mods?: Mods; label: string })[] => {
  const out: (Section | { kind: "bound"; field: string; mods?: Mods; label: string })[] = [];
  for (let k = 0; k < sections.length; k++) {
    const s = sections[k];
    const next = sections[k + 1];
    if (s.kind === "text" && next?.kind === "field") {
      out.push({ kind: "bound", field: next.field, mods: next.mods, label: s.text });
      k += 1;
    } else if (s.kind === "field") out.push({ kind: "bound", field: s.field, mods: s.mods, label: "" });
    else out.push(s);
  }
  return out;
};

const fitsInReplacement = (sep: SepKey) => sep !== "parenOpen" && sep !== "parenClose";

const pushLiteral = (out: string, text: string) => (out === "" || out.endsWith("/") ? out + text.trimStart() : out + text);

/** The separators right after `name[i]` that fit in a replacement, and the index of the last one. */
const runAfter = (name: Item[], i: number): [string, number] => {
  let j = i + 1;
  let run = "";
  for (let n = name[j]; n && "sep" in n; n = name[++j]) {
    if (n.sep === "slash" || !fitsInReplacement(n.sep)) return ["", i];
    run += SEP_TEXT[n.sep];
  }
  return [run, j - 1];
};

export const extensionOf = (s: NamingSettings): string => {
  // "Best" keeps the site's own audio: YouTube mostly gives opus, others m4a.
  if (s.audioOnly) return s.audioFormat === "best" ? "(m4a/opus)" : s.audioFormat;
  if (s.recodeVideo !== "none") return s.recodeVideo;
  if (s.remuxVideo !== "none") return s.remuxVideo;
  return "mp4";
};

/** `sep` joins the folders and the name; `title` replaces the sample title (tests). A conditional
 * field always shows its sample value. */
export const exampleFileName = (s: NamingSettings, sep: "\\" | "/" = "/", title?: string): string => {
  const sampleTitle = title ?? fieldByKey("title")!.sample;
  const sections = withoutDanglingSlashes(normalizeSections(s.fileName));
  const skip = (def: FieldDef) => def.type === "quality" && s.audioOnly;

  // Folders out of the list; each run of them takes one neighbouring separator with it (the one
  // after it, else the one before when nothing or a bracket follows). A bracket or paren is never taken alone: a folder right inside
  // a pair takes the pair (Rust build_output_template).
  const opens = (sep: SepKey) => sep === "bracketOpen" || sep === "parenOpen";
  const closes = (sep: SepKey) => sep === "bracketClose" || sep === "parenClose";
  const loose = (sep: SepKey) => sep !== "slash" && !opens(sep) && !closes(sep);
  let folders = "";
  const name: Item[] = [];
  let skipSep: number | null = null;
  const bound = bindTexts(sections);
  const isBoundFolder = (b: (typeof bound)[number] | undefined) => b?.kind === "bound" && !!b.mods?.folder;
  bound.forEach((sec, idx) => {
    if (sec.kind === "sep") {
      if (skipSep !== idx) name.push({ sep: sec.sep });
      return;
    }
    if (sec.kind === "text") {
      name.push({ text: sec.text });
      return;
    }
    if (sec.kind !== "bound") return;
    const def = fieldByKey(sec.field);
    if (!def) return;
    const mods = sec.mods ?? {};
    const label = sec.label;
    if (!mods.folder) {
      name.push({ def, mods, label });
      return;
    }
    // A label starts the folder name; a conditional field's goes with its value (Rust folder_text).
    if (!skip(def))
      folders += `${isPlain(def.key) ? label.trimStart() + plainText(def, mods, sampleTitle) : conditionalText(def, mods, label.trimStart(), "", sampleTitle)}/`;
    if (idx > 0 && isBoundFolder(bound[idx - 1])) return;
    let j = idx + 1;
    while (j < bound.length && isBoundFolder(bound[j])) j += 1;
    const nextSec = bound[j];
    const next = nextSec?.kind === "sep" ? nextSec.sep : null;
    const last = name[name.length - 1];
    const prev = last && "sep" in last ? last.sep : null;
    // Right after a field, the separator after it is the only one between two parts of the
    // name: it stays. (A closing bracket already ends in a space.)
    const afterField = name.length > 0 && prev === null;
    if (prev && next && opens(prev) && closes(next)) {
      name.pop();
      skipSep = j;
    } else if (next && loose(next) && !afterField) skipSep = j;
    else if (prev && loose(prev) && !(nextSec && !next)) name.pop();
  });

  let out = "";
  let pending = "";
  let pendingFits = true;
  let plainBefore = false;
  const isMember = (it: Item | undefined): it is { def: FieldDef; mods: Mods; label: string } =>
    !!it && "def" in it && (!alwaysWritten(it.def.key, it.mods) || skip(it.def));
  for (let i = 0; i < name.length; i++) {
    const item = name[i];
    if ("sep" in item) {
      if (item.sep === "slash") {
        // A folder name never ends in a space or a dot (Windows; yt-dlp writes "#" there).
        out = pushLiteral(out, pending.replace(/[\s.]+$/, "")) + "/";
        pending = "";
        pendingFits = true;
        plainBefore = false;
      } else {
        pending += SEP_TEXT[item.sep];
        pendingFits &&= fitsInReplacement(item.sep);
      }
      continue;
    }
    if ("text" in item) {
      // Always written; its trailing spaces wait with the separators (Rust Item::Text).
      const body = item.text.trimEnd();
      out = pushLiteral(out, pending + body);
      pending = item.text.slice(body.length);
      pendingFits = true;
      plainBefore = true;
      continue;
    }
    const { def, mods, label } = item;
    if (!isMember(item)) {
      out = pushLiteral(out, pending + label) + (writtenPlainly(def.key, mods) ? plainText(def, mods, sampleTitle) : conditionalText(def, mods, "", "", sampleTitle));
      pending = "";
      pendingFits = true;
      plainBefore = true;
      continue;
    }
    // Conditional fields side by side are one group: the separators around them are written
    // once, when any of them has a value (Rust shared_text).
    let j = i;
    while (isMember(name[j])) j += 1;
    const last = j - 1;
    const group = j - i >= 2;
    const kept = (name.slice(i, j) as { def: FieldDef; mods: Mods; label: string }[]).filter(m => !skip(m.def));
    const prev = name[i - 1];
    const opener = !!prev && "sep" in prev && (prev.sep === "bracketOpen" || prev.sep === "parenOpen");
    const carriesBefore = plainBefore || opener;
    const next = name[last + 1];
    const closer = next && "sep" in next && (next.sep === "bracketClose" || next.sep === "parenClose") ? next.sep : null;
    i = last;
    if (!kept.length) {
      // Never written (Quality in an audio download): its separators go with it.
      if (carriesBefore) {
        pending = "";
        if (closer) {
          i += 1;
          if (plainBefore) pending = " ";
        }
      } else {
        out = pushLiteral(out, pending);
        pending = "";
        i = runAfter(name, last)[1];
      }
      pendingFits = true;
      continue;
    }
    let pre = "";
    let suf = "";
    if (carriesBefore && pendingFits) {
      pre = pending;
      pending = "";
      if (closer === "bracketClose") {
        suf = plainBefore ? "]" : "] ";
        i += 1;
        if (plainBefore) pending = " ";
      }
    } else {
      out = pushLiteral(out, pending);
      pending = "";
      if (!plainBefore) [suf, i] = runAfter(name, last);
    }
    pendingFits = true;
    const atStart = out === "" || out.endsWith("/");
    if (group) {
      if (atStart) pre = pre.trimStart();
      if (pre) out += sanitize(pre, false);
      kept.forEach((m, n) => {
        const own = n === 0 && atStart && !pre ? m.label.trimStart() : m.label;
        out += conditionalText(m.def, m.mods, own, "", sampleTitle);
      });
      if (suf) out += sanitize(suf, false);
    } else {
      pre += kept[0].label;
      if (atStart) pre = pre.trimStart();
      out += conditionalText(kept[0].def, kept[0].mods, pre, suf, sampleTitle);
    }
  }
  // A dot at the end would meet the extension's: "..".
  if (plainBefore) out = pushLiteral(out, pending.replace(/[\s.]+$/, ""));
  else out = pushLiteral(out, pending) + sanitize(sampleTitle, false);

  // The extension joins after the folders are split: "(m4a/opus)" holds no folder.
  const path = `${folders}${out}`.split("/").join(sep);
  return `${path}.${extensionOf(s)}`;
};
