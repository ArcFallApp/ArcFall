import { z } from "zod";

export const selectOutputResponseSchema = z.string().nullable();

// Everything else about a download (folder, quality, file name, subtitles…) comes from the
// profile, read and checked in Rust; nothing else is sent.
// The format window (Ask for format): one row of a link's formats, as Rust's FormatEntry sends it.
// A `"none"` codec marks a video-only or audio-only stream.
export const formatEntrySchema = z.object({
  id: z.string(),
  ext: z.string(),
  vcodec: z.string().nullable(),
  acodec: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  fps: z.number().nullable(),
  tbr: z.number().nullable(),
  abr: z.number().nullable(),
  filesize: z.number().nullable(),
  filesizeApprox: z.number().nullable(),
  language: z.string().nullable(),
  formatNote: z.string().nullable()
});
/** A chapter as Rust reads it from yt-dlp's info (seconds). */
export const chapterSchema = z.object({ title: z.string(), startSec: z.number(), endSec: z.number() });
/** A single video's streams, or "a playlist/channel" (never asked: it downloads with the profile). */
export const formatsAnswerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("video"),
    title: z.string().nullable(),
    uploader: z.string().nullable(),
    thumb: z.string().nullable(),
    durationSec: z.number().nullable(),
    formats: z.array(formatEntrySchema),
    chapters: z.array(chapterSchema).default([])
  }),
  z.object({ kind: z.literal("playlist") })
]);
export const listFormatsRequestSchema = z.object({ url: z.string().min(1), profileId: z.string().min(1) });
/** What the window chose; Rust checks the id and container again. Title/uploader/thumb spare the
 * job its own metadata request. */
export const formatChoiceSchema = z.object({
  formatId: z.string().min(1),
  convert: z.boolean(),
  container: z.string().min(1),
  label: z.string(),
  /** No video stream chosen: Rust embeds no subtitles (as for an audio-only profile). */
  audioOnly: z.boolean().optional(),
  title: z.string().nullable().optional(),
  uploader: z.string().nullable().optional(),
  thumb: z.string().nullable().optional()
});
/** "Pick parts": chapters keep their title (Rust matches it), ranges are times only; end null =
 * to the video's end. Rust checks every value again. */
export const sectionsChoiceSchema = z.object({
  items: z
    .array(z.object({ title: z.string().optional(), start: z.number(), end: z.number().nullable() }))
    .min(1)
    .max(50),
  exact: z.boolean()
});
export const startDownloadRequestSchema = z.object({
  id: z.string().optional(),
  url: z.string().min(1),
  profileId: z.string().min(1),
  formatChoice: formatChoiceSchema.optional(),
  sections: sectionsChoiceSchema.optional(),
  /** "Try without downloading" (expert): Rust adds --simulate and drops the archive. */
  dryRun: z.boolean().optional()
});
export const restartWithFormatRequestSchema = z.object({
  id: z.string().min(1),
  formatId: z.string().min(1),
  convert: z.boolean(),
  container: z.string().min(1),
  audioOnly: z.boolean().optional(),
  label: z.string()
});
export const restartDownloadResponseSchema = z
  .object({ id: z.string(), title: z.string().nullable().optional() })
  .passthrough()
  .nullable();
export const downloadCommandLineResponseSchema = z.string().nullable();

export const cancelDownloadRequestSchema = z.object({ id: z.string().min(1) }).passthrough();
export const cancelDownloadResponseSchema = z.boolean();

export const pauseResumeRequestSchema = z.object({ id: z.string().min(1) }).passthrough();
export const pauseResumeResponseSchema = z.boolean();

export const versionResponseSchema = z.string();
export const toggleThemeResponseSchema = z.boolean();
export const windowActionRequestSchema = z
  .union([
    z
      .object({
        action: z.enum(["minimize", "maximize", "close", "quit"]).optional()
      })
      .passthrough(),
    z.string()
  ])
  .optional();
export const windowActionResponseSchema = z.boolean();
export const openPathRequestSchema = z.object({ path: z.string().min(1) }).passthrough();
export const openPathResponseSchema = z.boolean();
export const revealPathRequestSchema = z.object({ path: z.string().min(1) }).passthrough();
export const revealPathResponseSchema = z.boolean();
export const deletePathRequestSchema = z.object({ path: z.string().min(1) }).passthrough();
export const deletePathResponseSchema = z.enum(["deleted", "inUse", "failed"]);
export const getDefaultOutputResponseSchema = z.string();
export const pathExistsRequestSchema = z.object({ path: z.string().min(1) }).passthrough();
export const pathExistsResponseSchema = z.boolean();
// The year's finished downloads (Türük's New Year summary); never sent anywhere.
export const yearStatsRecordRequestSchema = z.object({ id: z.string().min(1), year: z.number().int() });
export const yearStatsRecordResponseSchema = z.boolean();
export const yearStatsGetRequestSchema = z.object({ year: z.number().int() });
export const yearStatsGetResponseSchema = z.object({ files: z.number(), bytes: z.number() });
export const autoStartResponseSchema = z.boolean();

// Profiles and app settings (src-tauri/src/settings/model.rs, same camelCase field names).
export const audioFormatSchema = z.enum(["mp3", "m4a", "opus", "flac", "wav", "best"]);
export const settingsLevelSchema = z.enum(["simple", "advanced", "expert"]);
export const audioQualitySchema = z.enum(["best", "320k", "256k", "192k", "128k"]);
export const remuxTargetSchema = z.enum(["none", "mp4", "mkv", "mov"]);
export const recodeTargetSchema = z.enum(["none", "mp4", "mkv", "webm"]);
export const subConvertSchema = z.enum(["none", "srt", "vtt", "ass"]);
/** `--cookies-from-browser`; same order as the menu and Rust's `CookieBrowser`. */
export const cookieBrowserSchema = z.enum(["none", "firefox", "chrome", "edge", "brave", "opera", "vivaldi"]);
export type CookieBrowser = z.infer<typeof cookieBrowserSchema>;
/** `cookiesBrowser`: the browser the job's cookies come from, null for none (Rust's frozen copy). */
export const startDownloadResponseSchema = z
  .object({
    id: z.string(),
    title: z.string().optional(),
    cookiesBrowser: cookieBrowserSchema.exclude(["none"]).nullable().optional()
  })
  .passthrough();
export const retriesSchema = z.enum(["3", "10", "20", "infinite"]);
export const fragmentsSchema = z.enum(["1", "2", "4", "8"]);
export const sponsorCategorySchema = z.enum([
  "sponsor",
  "intro",
  "outro",
  "selfpromo",
  "preview",
  "filler",
  "interaction",
  "music_offtopic"
]);
// Expert level (Ayarlar 3a).
export const sleepSubtitlesSchema = z.enum(["0", "1", "3", "5", "10"]);
export const fixupSchema = z.enum(["detectOrWarn", "warn", "never", "force"]);
export const ipVersionSchema = z.enum(["any", "v4", "v6"]);
export const sleepRequestsSchema = z.enum(["0", "1", "2", "5"]);
/** The file name: an ordered list of fields and separators (src-tauri/src/settings/file_name.rs). */
export const sepKeySchema = z.enum([
  "dash",
  "underscore",
  "dot",
  "slash",
  "space",
  "bracketOpen",
  "bracketClose",
  "parenOpen",
  "parenClose"
]);
export const dateFormatKeySchema = z.enum([
  "ymd-dash",
  "ymd",
  "dmy-slash",
  "mdy-dash",
  "month-d-y",
  "y",
  "y-slash-m",
  "dmy-dot",
  "y-dash-m"
]);
/** A field's bubble settings; Rust keeps only those its type has. */
export const modsSchema = z.object({
  maxLength: z.number().int().optional(),
  sanitize: z.boolean().optional(),
  asciiOnly: z.boolean().optional(),
  padding: z.number().int().optional(),
  dateFormat: dateFormatKeySchema.optional(),
  folder: z.boolean().optional(),
  /** Written in the field's place (with its separators) when it has no value. */
  defaultText: z.string().optional(),
  /** A field of the same type used when this one has no value. */
  altField: z.string().optional(),
  /** A date field's own strftime text, in place of dateFormat. */
  customDate: z.string().optional()
});
export const sectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("field"), field: z.string(), mods: modsSchema.optional() }),
  z.object({ kind: z.literal("sep"), sep: sepKeySchema }),
  /** The user's own text ("Sezon "): it goes with the field right after it (Rust Section::Text). */
  z.object({ kind: z.literal("text"), text: z.string() })
]);
export type SepKey = z.infer<typeof sepKeySchema>;
export type DateFormatKey = z.infer<typeof dateFormatKeySchema>;
export type Mods = z.infer<typeof modsSchema>;
export type Section = z.infer<typeof sectionSchema>;
export const profileSettingsSchema = z.object({
  outputDir: z.string().nullable(),
  fileName: z.array(sectionSchema),
  /** Expert mode's hand-written template, without the extension; Rust sends `null` when unset. */
  customTemplate: z.string().nullable().optional(),
  audioOnly: z.boolean(),
  quality: z.string(),
  /** "TV'de oynasın": H.264 + AAC streams into an MP4 (Rust `tv_applies`). */
  tvPlayable: z.boolean(),
  audioFormat: audioFormatSchema,
  writeSubs: z.boolean(),
  subLangs: z.string(),
  embedSubs: z.boolean(),
  embedThumbnail: z.boolean(),
  embedMetadata: z.boolean(),
  // Advanced level (src-tauri/src/settings/model.rs).
  audioQuality: audioQualitySchema,
  audioLanguage: z.string(),
  remuxVideo: remuxTargetSchema,
  recodeVideo: recodeTargetSchema,
  restrictFilenames: z.boolean(),
  overwrite: z.boolean(),
  autoSubs: z.boolean(),
  convertSubs: subConvertSchema,
  embedChapters: z.boolean(),
  splitChapters: z.boolean(),
  writeThumbnail: z.boolean(),
  writeDescription: z.boolean(),
  cookieFile: z.string().nullable(),
  cookiesBrowser: cookieBrowserSchema,
  cookiesFromBrowser: z.boolean(),
  rateLimit: z.string(),
  retries: retriesSchema,
  concurrentFragments: fragmentsSchema,
  sponsorBlock: z.boolean(),
  sponsorBlockRemove: z.array(sponsorCategorySchema),
  sponsorBlockMark: z.array(sponsorCategorySchema),
  useArchive: z.boolean(),
  archiveFile: z.string().nullable(),
  // Expert level (Ayarlar 3a).
  formatSort: z.string(),
  mtime: z.boolean(),
  sleepSubtitles: sleepSubtitlesSchema,
  writeInfoJson: z.boolean(),
  fixup: fixupSchema,
  noPart: z.boolean(),
  keepFragments: z.boolean(),
  abortOnUnavailableFragment: z.boolean(),
  /** Never exported (settings/transfer.rs NOT_EXPORTED_FIELDS). */
  sponsorBlockApi: z.string(),
  ipVersion: ipVersionSchema,
  userAgent: z.string(),
  sleepRequests: sleepRequestsSchema,
  verbose: z.boolean(),
  // Expert level (Ayarlar 3b-2). The dangerous ones (dangerFieldSchema) are written only through
  // setProfileDanger, after Rust's own confirmation window; a patch naming one is refused.
  noCheckCertificates: z.boolean(),
  execBefore: z.string(),
  execAfter: z.string(),
  rawArgs: z.string(),
  extractorArgs: z.string(),
  postprocessorArgs: z.string()
});
/** Rust's defaults for the fields added after the first profiles: advanced and
 * expert fields (ProfileSettings::default). */
export const advancedProfileDefaults = {
  audioQuality: "best",
  audioLanguage: "",
  tvPlayable: false,
  remuxVideo: "none",
  recodeVideo: "none",
  restrictFilenames: false,
  overwrite: false,
  autoSubs: false,
  convertSubs: "none",
  embedChapters: true,
  splitChapters: false,
  writeThumbnail: false,
  writeDescription: false,
  cookieFile: null,
  cookiesBrowser: "none",
  cookiesFromBrowser: false,
  rateLimit: "",
  retries: "10",
  concurrentFragments: "1",
  sponsorBlock: false,
  sponsorBlockRemove: ["sponsor"],
  sponsorBlockMark: [],
  useArchive: false,
  archiveFile: null,
  formatSort: "",
  mtime: false,
  sleepSubtitles: "0",
  writeInfoJson: false,
  fixup: "detectOrWarn",
  noPart: false,
  keepFragments: false,
  abortOnUnavailableFragment: false,
  sponsorBlockApi: "",
  ipVersion: "any",
  userAgent: "",
  sleepRequests: "0",
  verbose: false,
  noCheckCertificates: false,
  execBefore: "",
  execAfter: "",
  rawArgs: "",
  extractorArgs: "",
  postprocessorArgs: ""
} satisfies Partial<z.infer<typeof profileSettingsSchema>>;
export const profileSchema = z.object({ id: z.string(), name: z.string(), settings: profileSettingsSchema });
/** "URL çubuğunda kar": melts as you type, stays still, or is not there. */
export const urlSnowSchema = z.enum(["melt", "still", "off"]);
export type UrlSnow = z.infer<typeof urlSnowSchema>;
export const appSettingsSchema = z.object({
  language: z.string(),
  maxConcurrent: z.number().int(),
  closeToTray: z.boolean(),
  osNotifications: z.boolean(),
  autoClearCompleted: z.boolean(),
  decorations: z.boolean(),
  reduceMotion: z.boolean(),
  keepYtdlpUpdated: z.boolean(),
  checkAppUpdates: z.boolean(),
  settingsLevel: settingsLevelSchema,
  smartMode: z.boolean(),
  askFormatAlways: z.boolean(),
  askPartsAlways: z.boolean(),
  // One switch per decoration, under `decorations` (the main switch).
  decorSnowfall: z.boolean(),
  decorTurukSnow: z.boolean(),
  decorUrlSnow: urlSnowSchema,
  decorSpecialDays: z.boolean(),
  decorMoments: z.boolean(),
  decorDoneSpark: z.boolean()
});
// Smart Mode (src-tauri/src/settings/url_rules.rs): the first enabled rule that matches a link
// picks its profile. Matching itself runs only in Rust (matchUrlRule).
export const ruleKindSchema = z.enum(["contains", "regex"]);
export const urlRuleSchema = z.object({
  id: z.string(),
  /** Shown instead of the pattern when not empty. */
  label: z.string(),
  pattern: z.string(),
  kind: ruleKindSchema,
  profileId: z.string(),
  enabled: z.boolean()
});
export const urlRuleMatchSchema = z.object({
  ruleId: z.string(),
  label: z.string(),
  /** Shown when the label is empty. */
  pattern: z.string(),
  profileId: z.string(),
  profileName: z.string()
});
// Profile secrets (src-tauri/src/settings/secrets.rs): kept in secrets.json, never in the profile.
// The UI only learns whether each is saved; passwords never come here, the proxy only with its
// user info hidden. They are written only through setProfileSecret.
export const secretFieldSchema = z.enum(["videoPassword", "proxy", "username", "password", "headers"]);
export const secretStateSchema = z.enum(["none", "saved", "unreadable"]);
export const profileSecretsViewSchema = z.object({
  videoPassword: secretStateSchema,
  password: secretStateSchema,
  username: secretStateSchema,
  usernameText: z.string(),
  proxy: secretStateSchema,
  proxyDisplay: z.string(),
  /** The custom HTTP headers (Ayarlar 3b-2): they may carry Authorization or Cookie. */
  headers: secretStateSchema
});
// Ayarlar 3b-2 (src-tauri/src/settings/danger.rs DangerField): the values that can run commands
// or lower safety.
export const dangerFieldSchema = z.enum(["noCheckCertificates", "execBefore", "execAfter", "rawArgs", "postprocessorArgs"]);
export const settingsViewSchema = z.object({
  version: z.number(),
  activeProfileId: z.string(),
  profiles: z.array(profileSchema).min(1),
  app: appSettingsSchema,
  urlRules: z.array(urlRuleSchema),
  defaults: z.object({ profile: profileSettingsSchema, app: appSettingsSchema }),
  /** Per profile id; a profile without saved secrets has no entry. */
  secrets: z.record(z.string(), profileSecretsViewSchema),
  /** secrets.json could not be read and was cleared: the window shows a banner until dismissed. */
  secretsLost: z.boolean()
});
/** Rust's own Yes/Cancel window decided: saved (with the new view) or cancelled (nothing changed). */
export const dangerOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), view: settingsViewSchema }),
  z.object({ outcome: z.literal("cancelled") })
]);
export const importPreviewSchema = z.object({
  token: z.string(),
  profiles: z.array(
    z.object({
      name: z.string(),
      finalName: z.string(),
      droppedFields: z.number().int(),
      /** The file's dangerous values, shown whole; imported only when ticked and confirmed in Rust. */
      danger: z.array(z.object({ field: dangerFieldSchema, value: z.union([z.string(), z.boolean()]) }))
    })
  ),
  /** Profiles in the file left out because their name was unusable. */
  skipped: z.number().int(),
  /** Smart Mode rules that will be added; of those, ones whose profile is missing come in switched off. */
  rules: z.number().int(),
  rulesWithoutProfile: z.number().int(),
  /** Rules left out: unreadable, already in the list, or over the rule limit. */
  rulesSkipped: z.number().int()
});
export const templateErrorSchema = z.enum([
  "empty",
  "tooLong",
  "control",
  "outside",
  "syntax",
  "badChar",
  "reservedName",
  "folderName",
  "tooManyFolders",
  "folderExpr",
  "textTooLong",
  "dateCode",
  "sepTextTooLong"
]);
export type TemplateError = z.infer<typeof templateErrorSchema>;
/** Rust's check and approximate example name of a hand-written template (nothing is saved). */
export const customTemplatePreviewSchema = z.object({
  example: z.string().nullable(),
  error: templateErrorSchema.nullable(),
  normalized: z.string().nullable()
});
export type CustomTemplatePreview = z.infer<typeof customTemplatePreviewSchema>;
export const customTemplatePreviewRequestSchema = z.object({ text: z.string() });
/** Why Rust would refuse a file-name list (a field's default text or date format); saves nothing. */
export const fileNameCheckSchema = templateErrorSchema.nullable();
export const fileNameCheckRequestSchema = z.object({ fileName: z.array(sectionSchema) });
// A patch names only the fields it changes; Rust rejects the whole patch if one is invalid.
export const profilePatchSchema = profileSettingsSchema
  .omit({
    outputDir: true,
    cookieFile: true,
    archiveFile: true,
    noCheckCertificates: true,
    execBefore: true,
    execAfter: true,
    rawArgs: true,
    postprocessorArgs: true
  })
  .partial();
export const appSettingsPatchSchema = appSettingsSchema.partial();
export const idRequestSchema = z.object({ id: z.string().min(1) });
export const restartWithBrowserCookiesRequestSchema = z.object({
  id: z.string().min(1),
  profileId: z.string().min(1),
  browser: cookieBrowserSchema.exclude(["none"]).optional()
});
/** The browser Rust now sends (the card names it) and the queued job; no job when nothing was
 * frozen for the id (the renderer starts the URL fresh with that profile). */
export const restartWithBrowserCookiesResponseSchema = z.object({
  browser: cookieBrowserSchema.exclude(["none"]),
  job: z.object({ id: z.string(), title: z.string().nullable().optional() }).passthrough().nullable()
});
export const updateProfileRequestSchema = z.object({ id: z.string().min(1), patch: profilePatchSchema });
export const setProfileSecretRequestSchema = z.object({ id: z.string().min(1), field: secretFieldSchema, value: z.string() });
export const setProfileOutputDirRequestSchema = z.object({ id: z.string().min(1), path: z.string().min(1) });
// The profile settings holding a file picked in Rust's native dialog (never a path from the UI).
export const profileFileSchema = z.enum(["cookieFile", "archiveFile"]);
export const profileFileRequestSchema = z.object({ id: z.string().min(1), which: profileFileSchema });
export const createProfileRequestSchema = z.object({ name: z.string(), copyFrom: z.string().min(1).optional() });
export const renameProfileRequestSchema = z.object({ id: z.string().min(1), name: z.string() });
export const exportProfilesRequestSchema = z.object({ ids: z.array(z.string().min(1)).min(1) });
/** The ticked dangerous values: the profile's place in the preview and the field, never a value. */
export const dangerPickSchema = z.object({ profile: z.number().int().min(0), field: dangerFieldSchema });
export const importConfirmRequestSchema = z.object({ token: z.string().min(1), picks: z.array(dangerPickSchema) });
export const setProfileDangerRequestSchema = z.object({
  id: z.string().min(1),
  field: dangerFieldSchema,
  value: z.union([z.string(), z.boolean()])
});
export const urlRuleMatchRequestSchema = z.object({ url: z.string(), ignoreSwitch: z.boolean() });
export const addUrlRuleRequestSchema = z.object({ label: z.string(), pattern: z.string(), kind: ruleKindSchema, profileId: z.string().min(1) });
export const urlRulePatchSchema = urlRuleSchema.omit({ id: true }).partial();
export const updateUrlRuleRequestSchema = z.object({ id: z.string().min(1), patch: urlRulePatchSchema });
export const moveUrlRuleRequestSchema = z.object({ id: z.string().min(1), up: z.boolean() });
export const musicPresetRequestSchema = z.object({ profileName: z.string() });
// UI preferences kept across restarts. clipboardDecision: answer to the "download copied links
// automatically?" prompt; absent = ask again, null in a patch = reset. whatsNewSeen: last version
// whose release notes were shown.
export const clipboardDecisionSchema = z.enum(["allow", "deny"]);
export const preferencesSchema = z
  .object({
    sortAscending: z.boolean().optional(),
    clipboardDecision: clipboardDecisionSchema.optional(),
    dependencyDismissed: z.array(z.string()).optional(),
    whatsNewSeen: z.string().optional()
  })
  .passthrough();
export const preferencesPatchSchema = z.object({
  sortAscending: z.boolean().optional(),
  clipboardDecision: clipboardDecisionSchema.nullable().optional(),
  dependencyDismissed: z.array(z.string()).nullable().optional(),
  whatsNewSeen: z.string().optional()
});

// Dependency bootstrap (yt-dlp, Deno, ffmpeg): scan, size lookup, install and progress events.
export const toolNameSchema = z.enum(["ytdlp", "deno", "ffmpeg"]);
export const toolReportSchema = z.object({
  tool: toolNameSchema,
  state: z.enum(["ok", "outdated", "missing"]),
  version: z.string().nullable().optional(),
  source: z.enum(["app", "system"]).nullable().optional()
});
export const depsScanRequestSchema = z.object({ forceUpdateCheck: z.boolean().optional() });
export const depsScanResponseSchema = z.object({
  tools: z.array(toolReportSchema),
  ytdlpUpdate: z.string().nullable().optional()
});
export const depsToolsRequestSchema = z.object({ tools: z.array(toolNameSchema) });
export const depsSizesResponseSchema = z.record(z.string(), z.number());
export const depsInstallResponseSchema = z.array(
  z.object({
    tool: toolNameSchema,
    ok: z.boolean(),
    error: z.string().nullable().optional()
  })
);
export const depsCancelResponseSchema = z.boolean();

// ArcFall's own update (src-tauri/src/commands/update_commands.rs)
export const appUpdateCheckRequestSchema = z.object({ force: z.boolean().optional() });
export const appUpdateInfoSchema = z.object({
  version: z.string(),
  current: z.string(),
  size: z.number(),
  notes: z.unknown().nullable()
});
export type AppUpdateInfo = z.infer<typeof appUpdateInfoSchema>;
export const appUpdateCheckResponseSchema = appUpdateInfoSchema.nullable();
export const appUpdateInstallResponseSchema = z.null();
export const appUpdateCancelResponseSchema = z.boolean();
export const appUpdateProgressSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("downloading"), received: z.number(), total: z.number() }),
  z.object({ stage: z.literal("verifying") }),
  z.object({ stage: z.literal("waiting"), running: z.number() }),
  z.object({ stage: z.literal("restarting") })
]);
export type AppUpdateProgress = z.infer<typeof appUpdateProgressSchema>;
export const depsProgressSchema = z.object({
  tool: toolNameSchema,
  phase: z.enum(["download", "verify", "extract", "done"]),
  received: z.number(),
  total: z.number().nullable().optional()
});
export const getLogsRequestSchema = z.object({ id: z.string().min(1) }).passthrough();
export const logMetaSchema = z
  .object({
    id: z.string().optional(),
    status: z.string().optional(),
    percent: z.number().optional(),
    error: z.string().optional(),
    url: z.string().optional(),
    format: z.string().optional(),
    quality: z.string().optional(),
    title: z.string().optional(),
    thumb: z.string().nullable().optional(),
    outputDir: z.string().optional(),
    paused: z.boolean().optional(),
    eta: z.string().optional(),
    elapsed: z.string().optional(),
    speed: z.string().optional(),
    totalSize: z.string().optional(),
    path: z.string().optional(),
    // "archive": skipped because the download archive already lists the video (no file).
    skipped: z.string().optional(),
    // The finished file may not play on a TV.
    tvWarn: z.boolean().optional()
  })
  .passthrough()
  .optional();

export const getLogsResponseSchema = z.object({ lines: z.array(z.string()), meta: logMetaSchema.nullable().optional() });
export const openLogWindowRequestSchema = z.object({ id: z.string().min(1) }).passthrough();
export const openLogWindowResponseSchema = z.boolean();
export const downloadMetaRequestSchema = z.union([z.object({ id: z.string().min(1) }).passthrough(), z.string().min(1)]);
export const downloadMetaResponseSchema = logMetaSchema.nullable().optional();

export const downloadEventSchema = z
  .object({
    id: z.string(),
    status: z.string().optional(),
    percent: z.number().optional(),
    error: z.string().optional(),
    url: z.string().optional(),
    format: z.string().optional(),
    quality: z.string().optional(),
    title: z.string().optional(),
    thumb: z.string().nullable().optional(),
    outputDir: z.string().optional(),
    paused: z.boolean().optional(),
    line: z.string().optional(),
    skipped: z.string().optional(),
    tvWarn: z.boolean().optional()
  })
  .passthrough();

export const notifyEventSchema = z.object({
    type: z.enum(["success", "error"]),
    message: z.string()
  });

export const voidSchema = z.undefined();
export const clipboardTextResponseSchema = z.string().nullable();
export const startClipboardWatchRequestSchema = z
  .object({
    whitelist: z.array(z.string()).optional(),
    source: z.string().optional()
  })
  .passthrough()
  .optional();
export const startClipboardWatchResponseSchema = z.boolean();
export const stopClipboardWatchRequestSchema = z
  .object({
    source: z.string().optional()
  })
  .passthrough()
  .optional();
export const backgroundClipboardStatusResponseSchema = z.object({
  enabled: z.boolean()
});
export const focusMainResponseSchema = z.boolean();

// "When done: Sleep / Shut down" (src-tauri/src/commands/power_commands.rs).
export const powerActionSchema = z.enum(["sleep", "shutdown"]);
export type PowerAction = z.infer<typeof powerActionSchema>;
export const whenDoneStartRequestSchema = z.object({ action: powerActionSchema });
export const whenDoneTickSchema = z.object({ remaining: z.number().int().nonnegative() });
export type WhenDoneTick = z.infer<typeof whenDoneTickSchema>;
export const whenDoneResultSchema = z.object({ action: powerActionSchema, ok: z.boolean() });
export type WhenDoneResult = z.infer<typeof whenDoneResultSchema>;
/** The longest top-bar timer, in minutes (Rust's MAX_TIMER_MINUTES). */
export const MAX_TIMER_MINUTES = 1440;
export const timerStartRequestSchema = z.object({
  action: powerActionSchema,
  minutes: z.number().int().min(1).max(MAX_TIMER_MINUTES)
});
export const timerSetActionRequestSchema = z.object({ action: powerActionSchema });
export const whenDoneExpiredSchema = z.object({});

export type Preferences = z.infer<typeof preferencesSchema>;
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;
export type StartDownloadRequest = z.infer<typeof startDownloadRequestSchema>;
export type StartDownloadResponse = z.infer<typeof startDownloadResponseSchema>;
export type DownloadEventPayload = z.infer<typeof downloadEventSchema>;
export type NotifyEventPayload = z.infer<typeof notifyEventSchema>;
export type ToolName = z.infer<typeof toolNameSchema>;
export type ToolReport = z.infer<typeof toolReportSchema>;
export type DepsScanResult = z.infer<typeof depsScanResponseSchema>;
export type DepsInstallOutcome = z.infer<typeof depsInstallResponseSchema>[number];
export type DepsProgress = z.infer<typeof depsProgressSchema>;
export type DownloadMetaRequest = z.infer<typeof downloadMetaRequestSchema>;
export type DownloadMetaResponse = z.infer<typeof downloadMetaResponseSchema>;
export type AudioFormat = z.infer<typeof audioFormatSchema>;
export type SettingsLevel = z.infer<typeof settingsLevelSchema>;
export type ProfileSettings = z.infer<typeof profileSettingsSchema>;
export type FormatEntry = z.infer<typeof formatEntrySchema>;
export type FormatsAnswer = z.infer<typeof formatsAnswerSchema>;
export type FormatChoice = z.infer<typeof formatChoiceSchema>;
export type Chapter = z.infer<typeof chapterSchema>;
export type VideoAnswer = Extract<FormatsAnswer, { kind: "video" }>;
export type SectionsChoice = z.infer<typeof sectionsChoiceSchema>;
export type ProfileFile = z.infer<typeof profileFileSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type AppSettings = z.infer<typeof appSettingsSchema>;
export type SettingsView = z.infer<typeof settingsViewSchema>;
export type SecretField = z.infer<typeof secretFieldSchema>;
export type SecretState = z.infer<typeof secretStateSchema>;
export type ProfileSecretsView = z.infer<typeof profileSecretsViewSchema>;
/** What a profile without an entry in SettingsView.secrets has. */
export const NO_PROFILE_SECRETS: ProfileSecretsView = {
  videoPassword: "none",
  password: "none",
  username: "none",
  usernameText: "",
  proxy: "none",
  proxyDisplay: "",
  headers: "none"
};
export type ImportPreview = z.infer<typeof importPreviewSchema>;
export type DangerField = z.infer<typeof dangerFieldSchema>;
export type DangerPick = z.infer<typeof dangerPickSchema>;
export type DangerOutcome = z.infer<typeof dangerOutcomeSchema>;
export type ProfilePatch = z.infer<typeof profilePatchSchema>;
export type AppSettingsPatch = z.infer<typeof appSettingsPatchSchema>;
export type RuleKind = z.infer<typeof ruleKindSchema>;
export type UrlRule = z.infer<typeof urlRuleSchema>;
export type UrlRulePatch = z.infer<typeof urlRulePatchSchema>;
export type UrlRuleMatch = z.infer<typeof urlRuleMatchSchema>;
export type AddUrlRuleInput = z.infer<typeof addUrlRuleRequestSchema>;

// ---- Start schedule (src-tauri/src/services/start_schedule.rs, commands/schedule_commands.rs) ----

const minuteOfDay = z.number().int().min(0).max(1439);

export const startModeSchema = z.enum(["now", "once", "daily"]);
export type StartMode = z.infer<typeof startModeSchema>;

/** When downloads may start. `days`: bit0 = Monday … bit6 = Sunday. `onceAt`: Rust's local moment
 *  for "Bir kez" ("2026-12-29T02:00:00"), set by Rust. */
export const startScheduleSchema = z.object({
  mode: startModeSchema,
  onceMin: minuteOfDay,
  onceAt: z.string().nullable(),
  startMin: minuteOfDay,
  endMin: minuteOfDay,
  days: z.number().int().min(0).max(127),
  pauseAtEnd: z.boolean(),
  trayHintShown: z.boolean()
});
export type StartSchedule = z.infer<typeof startScheduleSchema>;

/** The download manager's start gate (`download:gate`). */
export const gateViewSchema = z.object({
  open: z.boolean(),
  opensAtMs: z.number().int().nullable(),
  startNow: z.array(z.string()),
  schedulePaused: z.array(z.string())
});
export type GateView = z.infer<typeof gateViewSchema>;
