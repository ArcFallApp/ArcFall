import type { DangerField, ProfileSettings, SecretField, SecretState, SettingsLevel } from "../../lib/ipc/types";
import { RESOLUTION_OPTIONS } from "../../config/resolutions";

/** 1 = Simple, 2 = Advanced, 3 = Expert. A level only decides what is shown, never what applies. */
export type Level = 1 | 2 | 3;

const LEVELS: SettingsLevel[] = ["simple", "advanced", "expert"];
export const levelOf = (l: SettingsLevel): Level => (LEVELS.indexOf(l) + 1 || 1) as Level;
export const settingsLevelOf = (l: Level): SettingsLevel => LEVELS[l - 1];

// Settings window sections, in the order of the spec's table.
export type SectionId =
  | "general"
  | "subtitles"
  | "thumbnail"
  | "playlists"
  | "login"
  | "download"
  | "sponsorblock"
  | "archive"
  | "network"
  | "scripts"
  | "expert"
  | "app"
  | "components"
  | "profiles"
  | "about";

type Scope = "profile" | "app";

const sec = (id: SectionId, scope: Scope) => ({
  id,
  titleKey: `settings.section.${id}.title`,
  descKey: `settings.section.${id}.desc`,
  scope
});

/** Every section; one with no row at the chosen level is not shown (phase 1 leaves several empty). */
export const SECTIONS: { id: SectionId; titleKey: string; descKey: string; scope: Scope }[] = [
  sec("general", "profile"),
  sec("subtitles", "profile"),
  sec("thumbnail", "profile"),
  sec("playlists", "profile"),
  sec("login", "profile"),
  sec("download", "profile"),
  sec("sponsorblock", "profile"),
  sec("archive", "profile"),
  sec("network", "profile"),
  sec("scripts", "profile"),
  sec("expert", "profile"),
  sec("app", "app"),
  sec("components", "app"),
  sec("profiles", "app"),
  sec("about", "app")
];

export type RowKind =
  | "switch"
  | "select"
  | "text"
  | "secret"
  | "path"
  | "file"
  | "template"
  | "multiselect"
  | "action"
  | "custom";

export type RowDef = {
  id: string;
  section: SectionId;
  level: Level;
  scope: Scope;
  kind: RowKind;
  titleKey: string;
  descKey: string;
  /** The yt-dlp option the row stands for, shown from Advanced up and searchable. */
  flag?: string;
  /** Field of ProfileSettings / AppSettings the row edits; none for rows with their own action. */
  field?: string;
  /** A secret row (kind "secret"): written only through setProfileSecret, never in a patch. */
  secret?: SecretField;
  /** A dangerous value (Ayarlar 3b-2): written only through setProfileDanger, which asks in Rust's
   * own window first; never in a patch. */
  dangerField?: DangerField;
  /** A secret written over several lines (the custom headers): Enter makes a new line. */
  multiline?: boolean;
  options?: { value: string | number; labelKey: string }[];
  /** Shown disabled with a "soon" label: not built yet, so it must not look like it works. */
  soon?: boolean;
  /** Lowers safety; shown with a warning. */
  danger?: boolean;
  /** Switch fields of the same scope this row hangs under, outermost first: indented, and
   * disabled while any of them is off (its value is kept). */
  needs?: string[];
};

const scopeOf = (section: SectionId): Scope => SECTIONS.find(s => s.id === section)!.scope;

const row = (
  section: SectionId,
  id: string,
  level: Level,
  kind: RowKind,
  extra: Partial<Omit<RowDef, "id" | "section" | "level" | "kind" | "scope" | "titleKey" | "descKey">> = {}
): RowDef => ({
  id,
  section,
  level,
  scope: scopeOf(section),
  kind,
  titleKey: `settings.row.${id}.title`,
  descKey: `settings.row.${id}.desc`,
  ...extra
});

const opts = (group: string, values: (string | number)[]) =>
  values.map(value => ({ value, labelKey: `settings.option.${group}.${value}` }));

export const AUDIO_FORMATS = ["mp3", "m4a", "opus", "flac", "wav", "best"] as const;
export const SPONSOR_CATEGORIES = [
  "sponsor",
  "intro",
  "outro",
  "selfpromo",
  "preview",
  "filler",
  "interaction",
  "music_offtopic"
] as const;

/** The decoration rows hang under the main switch. */
const D = ["decorations"];

export const ROWS: RowDef[] = [
  row("general", "outputDir", 1, "path", { field: "outputDir", flag: "-P" }),
  // The shared file-name editor shows under the File name row (SettingsWindow `below`).
  row("general", "fileName", 1, "template", { field: "fileName", flag: "-o" }),
  row("general", "audioOnly", 1, "switch", { field: "audioOnly", flag: "-x" }),
  row("general", "quality", 1, "select", {
    field: "quality",
    flag: "-f",
    options: RESOLUTION_OPTIONS.map(o => ({ value: o.value, labelKey: o.labelKey }))
  }),
  row("general", "tvPlayable", 1, "switch", { field: "tvPlayable", flag: "-f" }),
  row("general", "audioFormat", 1, "select", {
    field: "audioFormat",
    flag: "--audio-format",
    options: opts("audioFormat", [...AUDIO_FORMATS])
  }),
  // Advanced (Ayarlar 2. aşama).
  row("general", "audioQuality", 2, "select", {
    field: "audioQuality",
    flag: "--audio-quality",
    options: opts("audioQuality", ["best", "320k", "256k", "192k", "128k"])
  }),
  row("general", "audioLanguage", 2, "text", { field: "audioLanguage", flag: "-f" }),
  row("general", "remuxVideo", 2, "select", {
    field: "remuxVideo",
    flag: "--remux-video",
    options: opts("container", ["none", "mp4", "mkv", "mov"])
  }),
  row("general", "recodeVideo", 2, "select", {
    field: "recodeVideo",
    flag: "--recode-video",
    options: opts("container", ["none", "mp4", "mkv", "webm"])
  }),
  row("general", "restrictFilenames", 2, "switch", { field: "restrictFilenames", flag: "--restrict-filenames" }),
  row("general", "overwrite", 2, "switch", { field: "overwrite", flag: "--force-overwrites" }),
  // Expert (Ayarlar 3a).
  row("general", "formatSort", 3, "text", { field: "formatSort", flag: "--format-sort" }),
  row("general", "mtime", 3, "switch", { field: "mtime", flag: "--mtime" }),
  row("subtitles", "writeSubs", 1, "switch", { field: "writeSubs", flag: "--write-subs" }),
  row("subtitles", "subLangs", 1, "text", { field: "subLangs", flag: "--sub-langs" }),
  row("subtitles", "embedSubs", 1, "switch", { field: "embedSubs", flag: "--embed-subs" }),
  row("subtitles", "autoSubs", 2, "switch", { field: "autoSubs", flag: "--write-auto-subs" }),
  row("subtitles", "convertSubs", 2, "select", {
    field: "convertSubs",
    flag: "--convert-subs",
    options: opts("subFormat", ["none", "srt", "vtt", "ass"])
  }),
  row("subtitles", "sleepSubtitles", 3, "select", {
    field: "sleepSubtitles",
    flag: "--sleep-subtitles",
    options: opts("seconds", ["0", "1", "3", "5", "10"])
  }),
  row("thumbnail", "embedThumbnail", 1, "switch", { field: "embedThumbnail", flag: "--embed-thumbnail" }),
  row("thumbnail", "embedMetadata", 1, "switch", { field: "embedMetadata", flag: "--embed-metadata" }),
  row("thumbnail", "embedChapters", 2, "switch", { field: "embedChapters", flag: "--embed-chapters" }),
  row("thumbnail", "splitChapters", 2, "switch", { field: "splitChapters", flag: "--split-chapters" }),
  row("thumbnail", "writeThumbnail", 2, "switch", { field: "writeThumbnail", flag: "--write-thumbnail" }),
  row("thumbnail", "writeDescription", 2, "switch", { field: "writeDescription", flag: "--write-description" }),
  row("thumbnail", "writeInfoJson", 3, "switch", { field: "writeInfoJson", flag: "--write-info-json" }),
  row("thumbnail", "fixup", 3, "select", {
    field: "fixup",
    flag: "--fixup",
    options: opts("fixup", ["detectOrWarn", "warn", "never", "force"])
  }),
  row("playlists", "pickPlaylistItems", 1, "switch", { soon: true, flag: "--playlist-items" }),
  // Soon: every link is one card today; real list support is its own piece of work.
  row("playlists", "playlistReverse", 2, "switch", { soon: true, flag: "--playlist-reverse" }),
  row("playlists", "ignoreErrors", 2, "switch", { soon: true, flag: "--ignore-errors" }),
  row("playlists", "breakOnExisting", 2, "switch", { soon: true, flag: "--break-on-existing" }),
  row("playlists", "concatPlaylist", 3, "switch", { soon: true, flag: "--concat-playlist" }),
  row("login", "browserCookies", 1, "select", {
    field: "cookiesBrowser",
    flag: "--cookies-from-browser",
    options: opts("browser", ["none", "firefox", "chrome", "edge", "brave", "opera", "vivaldi"])
  }),
  // The same setting as the 🍪 button. Two rows, not one combined control: no new row kind.
  row("login", "browserCookiesOn", 1, "switch", { field: "cookiesFromBrowser" }),
  row("login", "videoPassword", 2, "secret", { secret: "videoPassword", flag: "--video-password" }),
  row("login", "username", 3, "secret", { secret: "username", flag: "--username" }),
  row("login", "password", 3, "secret", { secret: "password", flag: "--password" }),
  row("login", "cookieFile", 2, "file", { field: "cookieFile", flag: "--cookies" }),
  row("download", "rateLimit", 2, "text", { field: "rateLimit", flag: "--limit-rate" }),
  row("download", "retries", 2, "select", { field: "retries", flag: "--retries", options: opts("retries", ["3", "10", "20", "infinite"]) }),
  row("download", "concurrentFragments", 2, "select", {
    field: "concurrentFragments",
    flag: "--concurrent-fragments",
    options: opts("count", [1, 2, 4, 8]).map(o => ({ ...o, value: String(o.value) }))
  }),
  row("download", "noPart", 3, "switch", { field: "noPart", flag: "--no-part" }),
  row("download", "keepFragments", 3, "switch", { field: "keepFragments", flag: "--keep-fragments" }),
  row("download", "abortOnUnavailableFragment", 3, "switch", {
    field: "abortOnUnavailableFragment",
    flag: "--abort-on-unavailable-fragments"
  }),
  // No flag of its own: it turns on the two lists below, which carry the real options.
  row("sponsorblock", "sponsorBlock", 2, "switch", { field: "sponsorBlock" }),
  row("sponsorblock", "sponsorBlockRemove", 2, "multiselect", {
    field: "sponsorBlockRemove",
    flag: "--sponsorblock-remove",
    options: opts("sponsorCategory", [...SPONSOR_CATEGORIES])
  }),
  row("sponsorblock", "sponsorBlockMark", 2, "multiselect", {
    field: "sponsorBlockMark",
    flag: "--sponsorblock-mark",
    options: opts("sponsorCategory", [...SPONSOR_CATEGORIES])
  }),
  row("sponsorblock", "sponsorBlockApi", 3, "text", { field: "sponsorBlockApi", flag: "--sponsorblock-api" }),
  row("archive", "useArchive", 2, "switch", { field: "useArchive", flag: "--download-archive" }),
  row("archive", "archiveFile", 2, "file", { field: "archiveFile", flag: "--download-archive" }),
  row("network", "proxy", 2, "secret", { secret: "proxy", flag: "--proxy" }),
  // flagOf shows --force-ipv6 for v6.
  row("network", "ipVersion", 3, "select", { field: "ipVersion", flag: "--force-ipv4", options: opts("ipVersion", ["any", "v4", "v6"]) }),
  row("network", "userAgent", 3, "text", { field: "userAgent", flag: "--user-agent" }),
  row("network", "sleepRequests", 3, "select", {
    field: "sleepRequests",
    flag: "--sleep-requests",
    options: opts("seconds", ["0", "1", "2", "5"])
  }),
  // Ayarlar 3b-2. Headers are a secret (they may carry Authorization), not a dangerous value.
  row("network", "noCheckCertificates", 3, "switch", { dangerField: "noCheckCertificates", flag: "--no-check-certificates", danger: true }),
  row("network", "headers", 3, "secret", { secret: "headers", flag: "--add-headers", multiline: true }),
  row("scripts", "execBefore", 3, "text", { dangerField: "execBefore", flag: "--exec", danger: true }),
  row("scripts", "execAfter", 3, "text", { dangerField: "execAfter", flag: "--exec", danger: true }),
  row("expert", "verbose", 3, "switch", { field: "verbose", flag: "--verbose" }),
  // No single flag: the row holds any options the blocked list allows.
  row("expert", "rawArgs", 3, "text", { dangerField: "rawArgs", danger: true }),
  row("expert", "extractorArgs", 3, "text", { field: "extractorArgs", flag: "--extractor-args" }),
  row("expert", "postprocessorArgs", 3, "text", { dangerField: "postprocessorArgs", flag: "--postprocessor-args", danger: true }),
  row("app", "language", 1, "select", { field: "language", options: opts("language", ["turkish", "english"]) }),
  row("app", "maxConcurrent", 1, "select", { field: "maxConcurrent", options: opts("count", [1, 2, 3, 4, 5]) }),
  // No field: the HKCU Run value is the source of truth (useMenu.toggleAutoStart).
  row("app", "startWithWindows", 1, "switch"),
  row("app", "closeToTray", 1, "switch", { field: "closeToTray" }),
  row("app", "osNotifications", 1, "switch", { field: "osNotifications" }),
  // No field: the existing clipboard on/off toggle.
  row("app", "clipboardWatch", 1, "switch"),
  row("app", "autoClearCompleted", 1, "switch", { field: "autoClearCompleted" }),
  row("app", "checkAppUpdates", 1, "switch", { field: "checkAppUpdates" }),
  // Above the main switch, so the decoration rows that hang under it close the Simple list.
  row("app", "reduceMotion", 1, "switch", { field: "reduceMotion" }),
  row("app", "decorations", 1, "switch", { field: "decorations" }),
  // One per decoration (spec 8, Gelişmiş): they count only while the main switch is on.
  row("app", "decorSnowfall", 2, "switch", { field: "decorSnowfall", needs: D }),
  row("app", "decorTurukSnow", 2, "switch", { field: "decorTurukSnow", needs: D }),
  row("app", "decorUrlSnow", 2, "select", { field: "decorUrlSnow", needs: D, options: opts("decorUrlSnow", ["melt", "still", "off"]) }),
  row("app", "decorSpecialDays", 2, "switch", { field: "decorSpecialDays", needs: D }),
  row("app", "decorMoments", 2, "switch", { field: "decorMoments", needs: [...D, "decorSpecialDays"] }),
  row("app", "decorDoneSpark", 2, "switch", { field: "decorDoneSpark", needs: D }),
  row("app", "keepAwake", 2, "switch", { soon: true }),
  row("components", "keepYtdlpUpdated", 1, "switch", { field: "keepYtdlpUpdated" }),
  row("components", "updateChannel", 2, "select", {
    soon: true,
    flag: "--update-to",
    options: opts("updateChannel", ["stable", "nightly", "master"])
  }),
  row("components", "customYtdlpPath", 3, "path", { soon: true, danger: true }),
  row("components", "customFfmpegPath", 3, "path", { soon: true, danger: true, flag: "--ffmpeg-location" }),
  row("components", "jsRuntime", 3, "select", {
    soon: true,
    flag: "--js-runtimes",
    options: opts("jsRuntime", ["deno", "node", "bun", "off"])
  }),
  row("profiles", "exportProfiles", 1, "action"),
  row("profiles", "importProfiles", 1, "action"),
  row("profiles", "manageProfiles", 1, "custom"),
  row("profiles", "smartMode", 2, "switch", { field: "smartMode" }),
  row("profiles", "urlRules", 2, "custom"),
  row("about", "version", 1, "custom"),
  row("about", "project", 1, "custom"),
  row("about", "license", 1, "custom")
];

export const rowsFor = (section: SectionId, level: Level): RowDef[] =>
  ROWS.filter(r => r.section === section && r.level <= level);

export const visibleSections = (level: Level): SectionId[] =>
  SECTIONS.filter(s => rowsFor(s.id, level).length > 0).map(s => s.id);

/**
 * Looks for the query in every row's title, description and flag, at every level; a row above
 * the chosen level says which level shows it.
 */
export const searchRows = (
  query: string,
  level: Level,
  t: (k: string) => string
): { row: RowDef; needsLevel: Level | null }[] => {
  const needle = query.trim().toLocaleLowerCase("tr");
  if (!needle) return [];
  const has = (text: string | undefined) => Boolean(text && text.toLocaleLowerCase("tr").includes(needle));
  return ROWS.filter(r => has(t(r.titleKey)) || has(t(r.descKey)) || has(r.flag)).map(r => ({
    row: r,
    needsLevel: r.level > level ? r.level : null
  }));
};

/**
 * Rows above the chosen level whose value is not the default: they still apply, so the section
 * says how many there are and which level shows them. A secret row counts when something is
 * stored for it (`secrets`, the profile's secret states).
 */
/** The switch a row waits for (the outermost of its `needs` that is off), or null when it applies.
 * Shown as `settings.needs.<field>` under the row. */
export const waitingFor = (row: RowDef, values: Record<string, unknown>): string | null =>
  row.needs?.find(f => !values[f]) ?? null;

export const hiddenChangedCount = (
  section: SectionId,
  level: Level,
  values: Record<string, unknown>,
  defaults: Record<string, unknown>,
  secrets?: Record<SecretField, SecretState>
): { count: number; level: Level | null } => {
  const isChanged = (r: RowDef) => {
    if (r.secret !== undefined) return (secrets?.[r.secret] ?? "none") !== "none";
    const key = r.field ?? r.dangerField;
    return key !== undefined && JSON.stringify(values[key]) !== JSON.stringify(defaults[key]);
  };
  // A row waiting for its switch (decorations off) does nothing, whatever it holds.
  const changed = ROWS.filter(
    r => r.section === section && r.level > level && !r.soon && waitingFor(r, values) === null && isChanged(r)
  );
  if (changed.length === 0) return { count: 0, level: null };
  return { count: changed.length, level: Math.min(...changed.map(r => r.level)) as Level };
};

/**
 * Why a profile row has no effect with the other values (a translation key), or `null` when it
 * applies. Such a row stays visible and editable, dimmed, with the note under its description.
 */
export const inactiveNote = (rowId: string, s: ProfileSettings): string | null => {
  switch (rowId) {
    case "remuxVideo":
      if (s.audioOnly) return "settings.inactive.videoOnly";
      return s.recodeVideo !== "none" ? "settings.inactive.recodeWins" : null;
    case "recodeVideo":
      return s.audioOnly ? "settings.inactive.videoOnly" : null;
    case "tvPlayable":
      // The same rule as Rust's `tv_applies` (args_builder.rs), apart from Format sor's choice.
      if (s.audioOnly) return "settings.inactive.videoOnly";
      if (s.recodeVideo !== "none") return "settings.inactive.recodeWins";
      if (s.remuxVideo !== "none" && s.remuxVideo !== "mp4") return "settings.inactive.remuxWins";
      {
        const q = s.quality.trim();
        return /^\d+p$/.test(q) || q === "best" || q === "bestvideo+bestaudio/best"
          ? null
          : "settings.inactive.qualityPreset";
      }
    case "audioQuality":
      return s.audioOnly ? null : "settings.inactive.audioOnly";
    case "audioLanguage":
      // Only ArcFall's height presets and its "best video + audio" preset get a language choice.
      return s.audioOnly || /^\d+p$/.test(s.quality) || s.quality === "bestvideo+bestaudio/best"
        ? null
        : "settings.inactive.qualityPreset";
    case "embedSubs":
      // yt-dlp embeds subtitles only in videos (args_builder `embeds_subs` skips the flag).
      return s.audioOnly ? "settings.inactive.videoOnly" : null;
    case "autoSubs":
    case "subLangs":
      if (s.writeSubs || (s.embedSubs && !s.audioOnly)) return null;
      return s.embedSubs ? "settings.inactive.videoOnly" : "settings.inactive.needSubtitles";
    case "convertSubs":
      return s.writeSubs ? null : "settings.inactive.needWriteSubs";
    case "sponsorBlock":
      // On with both lists empty, args_builder sends no SponsorBlock option at all.
      return s.sponsorBlock && s.sponsorBlockRemove.length === 0 && s.sponsorBlockMark.length === 0
        ? "settings.inactive.noSponsorCategories"
        : null;
    case "sleepSubtitles":
      // args_builder sends it only when subtitles are written or embedded.
      if (s.writeSubs || (s.embedSubs && !s.audioOnly)) return null;
      return s.embedSubs ? "settings.inactive.videoOnly" : "settings.inactive.needSubtitles";
    case "sponsorBlockApi":
    case "sponsorBlockRemove":
    case "sponsorBlockMark":
      return s.sponsorBlock ? null : "settings.inactive.needSponsorBlock";
    case "archiveFile":
      return s.useArchive ? null : "settings.inactive.needArchive";
    case "browserCookiesOn":
      // Rust keeps it off without a browser (ProfileSettings::settle_cookies).
      return s.cookiesBrowser === "none" ? "settings.inactive.chooseBrowser" : null;
    case "cookieFile":
      // args_builder sends --cookies-from-browser instead of --cookies.
      return s.cookiesFromBrowser && s.cookiesBrowser !== "none" ? "settings.inactive.browserCookiesWin" : null;
    case "embedThumbnail":
      // Neither a wav file nor a webm recode can hold a cover (args_builder skips the flag).
      return (s.audioOnly && s.audioFormat === "wav") || (!s.audioOnly && s.recodeVideo === "webm")
        ? "settings.inactive.noCoverInFormat"
        : null;
    default:
      return null;
  }
};

export const showFlag = (level: Level, searching: boolean): boolean => level >= 2 || searching;

/**
 * The yt-dlp option a profile row stands for with these values. Chapters ride along with
 * --embed-metadata, so with metadata on, turning chapters off is what sends an option.
 */
export const flagOf = (row: RowDef, s: ProfileSettings): string | undefined => {
  if (row.id === "embedChapters" && s.embedMetadata && !s.embedChapters) return "--no-embed-chapters";
  if (row.id === "ipVersion" && s.ipVersion === "v6") return "--force-ipv6";
  return row.flag;
};
