import { browserRuleError } from "./browserRules";
import {
  preferencesSchema,
  preferencesPatchSchema,
  cancelDownloadRequestSchema,
  cancelDownloadResponseSchema,
  downloadEventSchema,
  notifyEventSchema,
  openPathRequestSchema,
  openPathResponseSchema,
  revealPathRequestSchema,
  revealPathResponseSchema,
  deletePathRequestSchema,
  deletePathResponseSchema,
  pauseResumeRequestSchema,
  pauseResumeResponseSchema,
  pathExistsRequestSchema,
  pathExistsResponseSchema,
  yearStatsRecordRequestSchema,
  yearStatsRecordResponseSchema,
  yearStatsGetRequestSchema,
  yearStatsGetResponseSchema,
  getLogsRequestSchema,
  getLogsResponseSchema,
  openLogWindowRequestSchema,
  openLogWindowResponseSchema,
  selectOutputResponseSchema,
  startDownloadRequestSchema,
  startDownloadResponseSchema,
  toggleThemeResponseSchema,
  clipboardTextResponseSchema,
  startClipboardWatchRequestSchema,
  startClipboardWatchResponseSchema,
  stopClipboardWatchRequestSchema,
  backgroundClipboardStatusResponseSchema,
  focusMainResponseSchema,
  whenDoneStartRequestSchema,
  whenDoneTickSchema,
  whenDoneResultSchema,
  timerStartRequestSchema,
  timerSetActionRequestSchema,
  whenDoneExpiredSchema,
  versionResponseSchema,
  voidSchema,
  windowActionResponseSchema,
  getDefaultOutputResponseSchema,
  depsScanRequestSchema,
  depsScanResponseSchema,
  depsToolsRequestSchema,
  depsSizesResponseSchema,
  depsInstallResponseSchema,
  depsCancelResponseSchema,
  depsProgressSchema,
  appUpdateCheckRequestSchema,
  appUpdateCheckResponseSchema,
  appUpdateInstallResponseSchema,
  appUpdateCancelResponseSchema,
  appUpdateProgressSchema,
  startScheduleSchema,
  gateViewSchema,
  windowActionRequestSchema,
  downloadMetaRequestSchema,
  downloadMetaResponseSchema,
  autoStartResponseSchema,
  restartDownloadResponseSchema,
  restartWithBrowserCookiesRequestSchema,
  restartWithBrowserCookiesResponseSchema,
  listFormatsRequestSchema,
  formatsAnswerSchema,
  restartWithFormatRequestSchema,
  downloadCommandLineResponseSchema,
  settingsViewSchema,
  profileSchema,
  appSettingsSchema,
  importPreviewSchema,
  idRequestSchema,
  updateProfileRequestSchema,
  setProfileSecretRequestSchema,
  setProfileDangerRequestSchema,
  dangerOutcomeSchema,
  setProfileOutputDirRequestSchema,
  profileFileRequestSchema,
  createProfileRequestSchema,
  renameProfileRequestSchema,
  appSettingsPatchSchema,
  exportProfilesRequestSchema,
  importConfirmRequestSchema,
  urlRuleSchema,
  urlRuleMatchSchema,
  urlRuleMatchRequestSchema,
  addUrlRuleRequestSchema,
  updateUrlRuleRequestSchema,
  moveUrlRuleRequestSchema,
  musicPresetRequestSchema,
  advancedProfileDefaults,
  type UrlRule,
  type SettingsView,
  type ProfileSettings,
  type AppSettings,
  customTemplatePreviewSchema,
  customTemplatePreviewRequestSchema,
  fileNameCheckSchema,
  fileNameCheckRequestSchema,
} from "./types";
import { z, ZodTypeAny } from "zod";
import {
  followStateSchema,
  followProbeSchema,
  followAddRequestSchema,
  channelPatchSchema,
  pauseChoiceSchema,
  followIntervalSchema,
  type FollowState
} from "../../features/follow/types";
import { reportError } from "../errorHandler";

const getApi = () =>
  typeof window !== "undefined" && (window as any).arcfallAPI ? (window as any).arcfallAPI : null;

// Browser mode only (`npm run dev:renderer`, no backend): one Default profile kept in memory with
// Rust's default values (src-tauri/src/settings/model.rs), so the settings screen can be worked on.
const browserProfileDefaults: ProfileSettings = {
  outputDir: null,
  fileName: [{ kind: "field", field: "title" }],
  audioOnly: false,
  quality: "1080p",
  audioFormat: "mp3",
  writeSubs: false,
  subLangs: "tr,en",
  embedSubs: false,
  embedThumbnail: false,
  embedMetadata: true,
  ...advancedProfileDefaults
};
const browserAppDefaults: AppSettings = {
  language: "english",
  maxConcurrent: 3,
  closeToTray: false,
  osNotifications: true,
  autoClearCompleted: false,
  decorations: true,
  reduceMotion: false,
  keepYtdlpUpdated: true,
  checkAppUpdates: true,
  settingsLevel: "simple",
  smartMode: false,
  askFormatAlways: false,
  askPartsAlways: false,
  decorSnowfall: true,
  decorTurukSnow: true,
  decorUrlSnow: "melt",
  decorSpecialDays: true,
  decorMoments: true,
  decorDoneSpark: true
};
const browserSettings: SettingsView = {
  version: 1,
  activeProfileId: "default",
  profiles: [{ id: "default", name: "Default", settings: { ...browserProfileDefaults } }],
  app: { ...browserAppDefaults },
  urlRules: [],
  defaults: { profile: browserProfileDefaults, app: browserAppDefaults },
  secrets: {},
  secretsLost: false
};
const browserRule = (id: string): UrlRule => {
  const rule = browserSettings.urlRules.find(r => r.id === id);
  if (!rule) throw new Error("rule not found");
  return rule;
};

// Used only when no backend is attached (plain browser via `npm run dev:renderer`). Stubs that
// would claim a filesystem action succeeded return false instead, so nothing reports fake success.
const fallback = {
  selectOutput: async () => null as string | null,
  startDownload: async (payload: any) => ({
    ...payload,
    id: crypto.randomUUID?.() ?? String(Date.now())
  }),
  cancelDownload: async () => true,
  pauseDownload: async () => false,
  resumeDownload: async () => false,
  forgetDownload: async () => false,
  getVersion: async () => "0.0.0-dev",
  scanDependencies: async () => ({
    tools: (["ytdlp", "deno", "ffmpeg"] as const).map(tool => ({ tool, state: "missing" as const })),
    ytdlpUpdate: null
  }),
  installDependencies: async (payload?: any) =>
    ((payload?.tools ?? []) as string[]).map(tool => ({ tool, ok: false, error: "busy" })),
  cancelDependencyInstall: async () => true,
  getDependencySizes: async () => ({}),
  appUpdateCheck: async () => null,
  appUpdateInstall: async () => null,
  appUpdateCancel: async () => false,
  windowAction: async () => true,
  openPath: async () => false,
  revealPath: async () => false,
  deletePath: async () => "failed" as const,
  getDefaultOutput: async () => "",
  pathExists: async () => false,
  yearStatsRecord: async () => false,
  yearStatsGet: async () => ({ files: 0, bytes: 0 }),
  getStoredPreferences: async () => ({}),
  setStoredPreferences: async () => ({}),
  getSettings: async () => structuredClone(browserSettings),
  updateProfile: async (payload: any) => {
    const profile = browserSettings.profiles.find(p => p.id === payload.id);
    if (!profile) throw new Error("profile not found");
    profile.settings = { ...profile.settings, ...payload.patch };
    return structuredClone(profile);
  },
  setProfileSecret: async () => {
    throw new Error("Saving a secret needs the ArcFall app.");
  },
  setProfileDanger: async () => {
    throw new Error("Saving this setting needs the ArcFall app.");
  },
  dismissSecretsLost: async () => structuredClone(browserSettings),
  profileOutputTemplate: async () => "%(title)s.%(ext)s",
  customTemplatePreview: async ({ text }: { text: string }) => ({ example: "Never Gonna Give You Up", error: null, normalized: text }),
  fileNameCheck: async () => null,
  setProfileOutputDir: async () => {
    throw new Error("Choosing a folder needs the ArcFall app.");
  },
  pickProfileFile: async () => {
    throw new Error("Choosing a file needs the ArcFall app.");
  },
  clearProfileFile: async () => {
    throw new Error("Choosing a file needs the ArcFall app.");
  },
  createProfile: async () => {
    throw new Error("Profiles need the ArcFall app.");
  },
  renameProfile: async () => {
    throw new Error("Profiles need the ArcFall app.");
  },
  deleteProfile: async () => {
    throw new Error("Profiles need the ArcFall app.");
  },
  setActiveProfile: async (payload: any) => {
    if (payload.id !== browserSettings.activeProfileId) throw new Error("profile not found");
  },
  updateAppSettings: async (patch: any) => {
    browserSettings.app = { ...browserSettings.app, ...patch };
    return structuredClone(browserSettings.app);
  },
  // Smart Mode rules in memory. Only `contains` rules match here: regex matching runs in Rust, so
  // a regex rule needs the ArcFall app.
  matchUrlRule: async (payload: any) => {
    if (!browserSettings.app.smartMode && !payload.ignoreSwitch) return null;
    const url = String(payload.url).toLowerCase();
    for (const rule of browserSettings.urlRules) {
      if (!rule.enabled || rule.kind !== "contains" || !url.includes(rule.pattern.toLowerCase())) continue;
      const profile = browserSettings.profiles.find(p => p.id === rule.profileId);
      if (!profile) continue;
      return { ruleId: rule.id, label: rule.label, pattern: rule.pattern, profileId: profile.id, profileName: profile.name };
    }
    return null;
  },
  addUrlRule: async (payload: any) => {
    const refused = browserRuleError(browserSettings.urlRules, browserSettings.profiles, payload, { adding: true });
    if (refused) throw new Error(refused);
    const rule: UrlRule = {
      id: crypto.randomUUID?.() ?? String(Date.now()),
      label: String(payload.label).trim(),
      pattern: String(payload.pattern).trim(),
      kind: payload.kind,
      profileId: payload.profileId,
      enabled: true
    };
    browserSettings.urlRules.push(rule);
    return structuredClone(rule);
  },
  updateUrlRule: async (payload: any) => {
    const next = { ...browserRule(payload.id), ...payload.patch };
    const refused = browserRuleError(browserSettings.urlRules, browserSettings.profiles, next, {
      exceptId: payload.id,
      checkProfile: "profileId" in payload.patch
    });
    if (refused) throw new Error(refused);
    Object.assign(browserRule(payload.id), next, { label: next.label.trim(), pattern: next.pattern.trim() });
    return structuredClone(browserRule(payload.id));
  },
  removeUrlRule: async (payload: any) => {
    browserRule(payload.id);
    browserSettings.urlRules = browserSettings.urlRules.filter(r => r.id !== payload.id);
    return structuredClone(browserSettings);
  },
  moveUrlRule: async (payload: any) => {
    const rules = browserSettings.urlRules;
    const index = rules.indexOf(browserRule(payload.id));
    const target = payload.up ? index - 1 : index + 1;
    if (target >= 0 && target < rules.length) [rules[index], rules[target]] = [rules[target], rules[index]];
    return structuredClone(browserSettings);
  },
  addMusicPreset: async () => {
    throw new Error("Profiles need the ArcFall app.");
  },
  exportProfiles: async () => false,
  importProfilesPick: async () => null,
  importProfilesConfirm: async () => {
    throw new Error("Importing profiles needs the ArcFall app.");
  },
  restartDownload: async () => null,
  restartWithBrowserCookies: async () => {
    throw new Error("Browser cookies need the ArcFall app.");
  },
  listFormats: async () => {
    throw new Error("Choosing a format needs the ArcFall app.");
  },
  restartWithFormat: async () => null,
  getDownloadCommandLine: async () => null,
  getAutoStart: async () => false,
  setAutoStart: async () => false,
  readClipboardText: async () => null,
  startClipboardWatch: async () => false,
  stopClipboardWatch: async () => true,
  getBackgroundClipboardStatus: async () => ({ enabled: false }),
  focusMainWindow: async () => true,
  openAppDataDir: async () => false,
  whenDoneStart: async () => false,
  whenDoneCancel: async () => false,
  whenDoneNow: async () => false,
  timerStart: async () => null,
  timerSetAction: async () => false,
  getLogs: async () => ({ lines: [], meta: null }),
  openLogWindow: async (payload?: any) => {
    const id = payload?.id ?? payload;
    if (!id || typeof window === "undefined") return false;
    const url = `${window.location.origin}${window.location.pathname}#/log/${encodeURIComponent(id)}`;
    window.open(url, "_blank", "noopener");
    return true;
  },
  onDownload: () => () => {},
  onNotify: () => () => {},
  onClipboard: () => () => {},
  onClipboardStatus: () => () => {},
  onDependencyProgress: () => () => {},
  onAppUpdateProgress: () => () => {},
  onWhenDoneTick: () => () => {},
  onWhenDoneResult: () => () => {},
  onWhenDoneExpired: () => () => {},
  getDownloadMeta: async () => null,
  // Start schedule needs the app: the browser preview starts everything at once.
  startScheduleGet: async () => ({
    mode: "now",
    onceMin: 120,
    onceAt: null,
    startMin: 60,
    endMin: 420,
    days: 127,
    pauseAtEnd: true,
    trayHintShown: false
  }),
  startScheduleSet: async (s: unknown) => s,
  startScheduleTrayHintShown: async () => null,
  downloadStartNow: async () => false,
  downloadGateGet: async () => ({ open: true, opensAtMs: null, startNow: [], schedulePaused: [] }),
  onGate: () => () => {},
  onScheduleChanged: () => () => {},
  // Channel follow needs the app: the browser preview shows an empty list.
  followState: async (): Promise<FollowState> => ({ version: 1, interval: "h1", trayHintShown: false, channels: [] }),
  followProbe: async () => {
    throw new Error("Following a channel needs the ArcFall app.");
  },
  followAdd: async () => {
    throw new Error("Following a channel needs the ArcFall app.");
  },
  followRemove: async () => null,
  followPause: async () => null,
  followResume: async () => null,
  followDecide: async () => null,
  followSet: async () => null,
  followInterval: async () => null,
  followCheckNow: async () => null,
  followViewed: async () => null,
  followRetry: async () => null,
  followTrayHintShown: async () => null,
  followFollowedKey: async () => null,
  onFollowChanged: () => () => {}
};

type Transformer<T> = (input: T) => T;

const identity = <T>(v: T) => v;

async function safeInvoke<TInputSchema extends ZodTypeAny, TOutputSchema extends ZodTypeAny>({
  method,
  inputSchema,
  outputSchema,
  payload,
  transform = identity,
  quiet = []
}: {
  method: keyof typeof fallback;
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
  payload?: z.input<TInputSchema>;
  transform?: Transformer<z.infer<TInputSchema>>;
  /** Error codes the caller expects and handles itself; they are rethrown without a log line. */
  quiet?: readonly string[];
}): Promise<z.infer<TOutputSchema>> {
  try {
    const parsedInput = inputSchema.parse(payload);
    const preparedInput = transform(parsedInput);
    const api = getApi();
    const fn = api?.[method as string] ?? (fallback as any)[method];
    const result = await fn(preparedInput);
    return await (outputSchema.parseAsync(result) as Promise<z.infer<TOutputSchema>>);
  } catch (err) {
    if (!(typeof err === "string" && quiet.includes(err))) reportError(err, { source: "ipc", info: method });
    throw err;
  }
}

export type DownloadEventChannel = "download:progress" | "download:complete" | "download:error" | "download:status" | "download:log";

export function subscribeDownload(event: DownloadEventChannel, handler: (payload: z.infer<typeof downloadEventSchema>) => void) {
  const api = getApi();
  const subscribe = api?.onDownload ?? fallback.onDownload;
  const unsubscribe = subscribe(event, (raw: unknown) => {
    const parsed = downloadEventSchema.parse(raw);
    handler(parsed);
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

export function subscribeNotify(handler: (payload: z.infer<typeof notifyEventSchema>) => void) {
  const api = getApi();
  const subscribe = api?.onNotify ?? fallback.onNotify;
  const unsubscribe = subscribe((raw: unknown) => {
    const parsed = notifyEventSchema.parse(raw);
    handler(parsed);
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

export function subscribeClipboard(handler: (url: string) => void) {
  const api = getApi();
  const subscribe = api?.onClipboard ?? (() => () => {});
  const unsubscribe = subscribe((raw: unknown) => {
    if (typeof raw === "string") handler(raw);
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

export function subscribeClipboardStatus(handler: (enabled: boolean) => void) {
  const api = getApi();
  const subscribe = api?.onClipboardStatus ?? (() => () => {});
  const unsubscribe = subscribe((raw: unknown) => {
    if (typeof raw === "boolean") handler(raw);
    if (raw && typeof raw === "object" && "enabled" in (raw as any)) {
      handler(Boolean((raw as any).enabled));
    }
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

export function subscribeDependencyProgress(handler: (payload: z.infer<typeof depsProgressSchema>) => void) {
  const api = getApi();
  const subscribe = api?.onDependencyProgress ?? fallback.onDependencyProgress;
  const unsubscribe = subscribe((raw: unknown) => {
    const parsed = depsProgressSchema.parse(raw);
    handler(parsed);
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

/** Rust changed follow.json (a check, a download's progress, a command). */
export function subscribeFollowChanged(handler: () => void) {
  const api = getApi();
  const subscribe = api?.onFollowChanged ?? fallback.onFollowChanged;
  const unsubscribe = subscribe(() => handler());
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

// A malformed event is dropped, not thrown inside Tauri's listener.
function subscribeParsed<T>(
  method: "onWhenDoneTick" | "onWhenDoneResult" | "onWhenDoneExpired" | "onGate" | "onScheduleChanged" | "onAppUpdateProgress",
  schema: z.ZodType<T>,
  handler: (payload: T) => void
) {
  const api = getApi();
  const subscribe = api?.[method] ?? fallback[method];
  const unsubscribe = subscribe((raw: unknown) => {
    const parsed = schema.safeParse(raw);
    if (parsed.success) handler(parsed.data);
  });
  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}

export const subscribeWhenDoneTick = (handler: (payload: z.infer<typeof whenDoneTickSchema>) => void) =>
  subscribeParsed("onWhenDoneTick", whenDoneTickSchema, handler);

export const subscribeWhenDoneResult = (handler: (payload: z.infer<typeof whenDoneResultSchema>) => void) =>
  subscribeParsed("onWhenDoneResult", whenDoneResultSchema, handler);

export const subscribeWhenDoneExpired = (handler: () => void) =>
  subscribeParsed("onWhenDoneExpired", whenDoneExpiredSchema, () => handler());

/** Where the app update install is (`app-update:progress`). */
export const subscribeAppUpdateProgress = (handler: (payload: z.infer<typeof appUpdateProgressSchema>) => void) =>
  subscribeParsed("onAppUpdateProgress", appUpdateProgressSchema, handler);

/** The download manager's start gate changed (`download:gate`). */
export const subscribeGate = (handler: (payload: z.infer<typeof gateViewSchema>) => void) =>
  subscribeParsed("onGate", gateViewSchema, handler);

/** Rust changed the start schedule ("Bir kez" became "Hemen"). */
export const subscribeScheduleChanged = (handler: (payload: z.infer<typeof startScheduleSchema>) => void) =>
  subscribeParsed("onScheduleChanged", startScheduleSchema, handler);

export const contract = {
  selectOutput: () =>
    safeInvoke({ method: "selectOutput", inputSchema: voidSchema, outputSchema: selectOutputResponseSchema }),
  startDownload: (payload: z.infer<typeof startDownloadRequestSchema>) =>
    safeInvoke({
      method: "startDownload",
      inputSchema: startDownloadRequestSchema,
      outputSchema: startDownloadResponseSchema,
      payload
    }),
  cancelDownload: (payload: z.infer<typeof cancelDownloadRequestSchema>) =>
    safeInvoke({
      method: "cancelDownload",
      inputSchema: cancelDownloadRequestSchema,
      outputSchema: cancelDownloadResponseSchema,
      payload
    }),
  pauseDownload: (payload: z.infer<typeof pauseResumeRequestSchema>) =>
    safeInvoke({
      method: "pauseDownload",
      inputSchema: pauseResumeRequestSchema,
      outputSchema: pauseResumeResponseSchema,
      payload
    }),
  resumeDownload: (payload: z.infer<typeof pauseResumeRequestSchema>) =>
    safeInvoke({
      method: "resumeDownload",
      inputSchema: pauseResumeRequestSchema,
      outputSchema: pauseResumeResponseSchema,
      payload
    }),
  forgetDownload: (payload: z.infer<typeof pauseResumeRequestSchema>) =>
    safeInvoke({
      method: "forgetDownload",
      inputSchema: pauseResumeRequestSchema,
      outputSchema: pauseResumeResponseSchema,
      payload
    }),
  getLogs: (payload: z.infer<typeof getLogsRequestSchema>) =>
    safeInvoke({
      method: "getLogs",
      inputSchema: getLogsRequestSchema,
      outputSchema: getLogsResponseSchema,
      payload
    }),
  openLogWindow: (payload: z.infer<typeof openLogWindowRequestSchema>) =>
    safeInvoke({
      method: "openLogWindow",
      inputSchema: openLogWindowRequestSchema,
      outputSchema: openLogWindowResponseSchema,
      payload
    }),
  getVersion: () =>
    safeInvoke({ method: "getVersion", inputSchema: voidSchema, outputSchema: versionResponseSchema }),
  windowAction: (payload?: z.infer<typeof windowActionRequestSchema>) =>
    safeInvoke({
      method: "windowAction",
      inputSchema: windowActionRequestSchema,
      outputSchema: windowActionResponseSchema,
      payload
    }),
  openPath: (payload: z.infer<typeof openPathRequestSchema>) =>
    safeInvoke({
      method: "openPath",
      inputSchema: openPathRequestSchema,
      outputSchema: openPathResponseSchema,
      payload
    }),
  revealPath: (payload: z.infer<typeof revealPathRequestSchema>) =>
    safeInvoke({
      method: "revealPath",
      inputSchema: revealPathRequestSchema,
      outputSchema: revealPathResponseSchema,
      payload
    }),
  deletePath: (payload: z.infer<typeof deletePathRequestSchema>) =>
    safeInvoke({
      method: "deletePath",
      inputSchema: deletePathRequestSchema,
      outputSchema: deletePathResponseSchema,
      payload
    }),
  getDefaultOutput: () =>
    safeInvoke({
      method: "getDefaultOutput",
      inputSchema: voidSchema,
      outputSchema: getDefaultOutputResponseSchema
    }),
  scanDependencies: (payload: z.infer<typeof depsScanRequestSchema>) =>
    safeInvoke({
      method: "scanDependencies",
      inputSchema: depsScanRequestSchema,
      outputSchema: depsScanResponseSchema,
      payload
    }),
  installDependencies: (payload: z.infer<typeof depsToolsRequestSchema>) =>
    safeInvoke({
      method: "installDependencies",
      inputSchema: depsToolsRequestSchema,
      outputSchema: depsInstallResponseSchema,
      payload
    }),
  cancelDependencyInstall: () =>
    safeInvoke({
      method: "cancelDependencyInstall",
      inputSchema: voidSchema,
      outputSchema: depsCancelResponseSchema
    }),
  appUpdateCheck: (payload: z.infer<typeof appUpdateCheckRequestSchema>) =>
    safeInvoke({
      method: "appUpdateCheck",
      inputSchema: appUpdateCheckRequestSchema,
      outputSchema: appUpdateCheckResponseSchema,
      // Offline or rate-limited: the start-up check simply tries again next time.
      quiet: ["network"],
      payload
    }),
  appUpdateInstall: () =>
    safeInvoke({
      method: "appUpdateInstall",
      inputSchema: voidSchema,
      outputSchema: appUpdateInstallResponseSchema,
      quiet: ["cancelled"]
    }),
  appUpdateCancel: () =>
    safeInvoke({ method: "appUpdateCancel", inputSchema: voidSchema, outputSchema: appUpdateCancelResponseSchema }),
  getDependencySizes: (payload: z.infer<typeof depsToolsRequestSchema>) =>
    safeInvoke({
      method: "getDependencySizes",
      inputSchema: depsToolsRequestSchema,
      outputSchema: depsSizesResponseSchema,
      payload
    }),
  pathExists: (payload: z.infer<typeof pathExistsRequestSchema>) =>
    safeInvoke({
      method: "pathExists",
      inputSchema: pathExistsRequestSchema,
      outputSchema: pathExistsResponseSchema,
      payload
    }),
  yearStatsRecord: (payload: z.infer<typeof yearStatsRecordRequestSchema>) =>
    safeInvoke({
      method: "yearStatsRecord",
      inputSchema: yearStatsRecordRequestSchema,
      outputSchema: yearStatsRecordResponseSchema,
      payload
    }),
  yearStatsGet: (payload: z.infer<typeof yearStatsGetRequestSchema>) =>
    safeInvoke({
      method: "yearStatsGet",
      inputSchema: yearStatsGetRequestSchema,
      outputSchema: yearStatsGetResponseSchema,
      payload
    }),
  // Settings and profiles. Like every call here these throw on failure (safeInvoke rethrows), so
  // the settings screen can tell the user what went wrong.
  getSettings: () => safeInvoke({ method: "getSettings", inputSchema: voidSchema, outputSchema: settingsViewSchema }),
  updateProfile: (payload: z.infer<typeof updateProfileRequestSchema>) =>
    safeInvoke({ method: "updateProfile", inputSchema: updateProfileRequestSchema, outputSchema: profileSchema, payload }),
  /** The only way a secret is written; an empty value clears it. Answers with the whole view. */
  setProfileSecret: (payload: z.infer<typeof setProfileSecretRequestSchema>) =>
    safeInvoke({ method: "setProfileSecret", inputSchema: setProfileSecretRequestSchema, outputSchema: settingsViewSchema, payload }),
  /** A dangerous value (Ayarlar 3b-2): Rust validates it, asks in its own window, then saves. */
  setProfileDanger: (payload: z.infer<typeof setProfileDangerRequestSchema>) =>
    safeInvoke({ method: "setProfileDanger", inputSchema: setProfileDangerRequestSchema, outputSchema: dangerOutcomeSchema, payload }),
  dismissSecretsLost: () => safeInvoke({ method: "dismissSecretsLost", inputSchema: voidSchema, outputSchema: settingsViewSchema }),
  profileOutputTemplate: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "profileOutputTemplate", inputSchema: idRequestSchema, outputSchema: z.string(), payload }),
  customTemplatePreview: (payload: z.infer<typeof customTemplatePreviewRequestSchema>) =>
    safeInvoke({
      method: "customTemplatePreview",
      inputSchema: customTemplatePreviewRequestSchema,
      outputSchema: customTemplatePreviewSchema,
      payload
    }),
  fileNameCheck: (payload: z.infer<typeof fileNameCheckRequestSchema>) =>
    safeInvoke({ method: "fileNameCheck", inputSchema: fileNameCheckRequestSchema, outputSchema: fileNameCheckSchema, payload }),
  setProfileOutputDir: (payload: z.infer<typeof setProfileOutputDirRequestSchema>) =>
    safeInvoke({ method: "setProfileOutputDir", inputSchema: setProfileOutputDirRequestSchema, outputSchema: profileSchema, payload }),
  /** Rust opens the dialog and saves the pick; `null` when the user cancels. */
  pickProfileFile: (payload: z.infer<typeof profileFileRequestSchema>) =>
    safeInvoke({ method: "pickProfileFile", inputSchema: profileFileRequestSchema, outputSchema: profileSchema.nullable(), payload }),
  clearProfileFile: (payload: z.infer<typeof profileFileRequestSchema>) =>
    safeInvoke({ method: "clearProfileFile", inputSchema: profileFileRequestSchema, outputSchema: profileSchema, payload }),
  createProfile: (payload: z.infer<typeof createProfileRequestSchema>) =>
    safeInvoke({ method: "createProfile", inputSchema: createProfileRequestSchema, outputSchema: profileSchema, payload }),
  renameProfile: (payload: z.infer<typeof renameProfileRequestSchema>) =>
    safeInvoke({ method: "renameProfile", inputSchema: renameProfileRequestSchema, outputSchema: profileSchema, payload }),
  deleteProfile: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "deleteProfile", inputSchema: idRequestSchema, outputSchema: settingsViewSchema, payload }),
  setActiveProfile: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "setActiveProfile", inputSchema: idRequestSchema, outputSchema: z.null().optional(), payload }),
  updateAppSettings: (patch: z.infer<typeof appSettingsPatchSchema>) =>
    safeInvoke({ method: "updateAppSettings", inputSchema: appSettingsPatchSchema, outputSchema: appSettingsSchema, payload: patch }),
  exportProfiles: (payload: z.infer<typeof exportProfilesRequestSchema>) =>
    safeInvoke({ method: "exportProfiles", inputSchema: exportProfilesRequestSchema, outputSchema: z.boolean(), payload }),
  importProfilesPick: () =>
    safeInvoke({ method: "importProfilesPick", inputSchema: voidSchema, outputSchema: importPreviewSchema.nullable() }),
  importProfilesConfirm: (payload: z.infer<typeof importConfirmRequestSchema>) =>
    safeInvoke({ method: "importProfilesConfirm", inputSchema: importConfirmRequestSchema, outputSchema: dangerOutcomeSchema, payload }),
  /** The rule and profile a link would use; `null` when none applies. */
  matchUrlRule: (payload: z.infer<typeof urlRuleMatchRequestSchema>) =>
    safeInvoke({ method: "matchUrlRule", inputSchema: urlRuleMatchRequestSchema, outputSchema: urlRuleMatchSchema.nullable(), payload }),
  addUrlRule: (payload: z.infer<typeof addUrlRuleRequestSchema>) =>
    safeInvoke({ method: "addUrlRule", inputSchema: addUrlRuleRequestSchema, outputSchema: urlRuleSchema, payload }),
  updateUrlRule: (payload: z.infer<typeof updateUrlRuleRequestSchema>) =>
    safeInvoke({ method: "updateUrlRule", inputSchema: updateUrlRuleRequestSchema, outputSchema: urlRuleSchema, payload }),
  removeUrlRule: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "removeUrlRule", inputSchema: idRequestSchema, outputSchema: settingsViewSchema, payload }),
  moveUrlRule: (payload: z.infer<typeof moveUrlRuleRequestSchema>) =>
    safeInvoke({ method: "moveUrlRule", inputSchema: moveUrlRuleRequestSchema, outputSchema: settingsViewSchema, payload }),
  addMusicPreset: (payload: z.infer<typeof musicPresetRequestSchema>) =>
    safeInvoke({ method: "addMusicPreset", inputSchema: musicPresetRequestSchema, outputSchema: settingsViewSchema, payload }),
  restartDownload: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "restartDownload", inputSchema: idRequestSchema, outputSchema: restartDownloadResponseSchema, payload }),
  restartWithBrowserCookies: (payload: z.infer<typeof restartWithBrowserCookiesRequestSchema>) =>
    safeInvoke({
      method: "restartWithBrowserCookies",
      inputSchema: restartWithBrowserCookiesRequestSchema,
      outputSchema: restartWithBrowserCookiesResponseSchema,
      payload
    }),
  /** A link's formats for the format window, asked with the profile's login/network options. */
  listFormats: (payload: z.infer<typeof listFormatsRequestSchema>) =>
    safeInvoke({ method: "listFormats", inputSchema: listFormatsRequestSchema, outputSchema: formatsAnswerSchema, payload }),
  /** Restarts a failed job's frozen copy with a newly chosen format; `null` when nothing is frozen. */
  restartWithFormat: (payload: z.infer<typeof restartWithFormatRequestSchema>) =>
    safeInvoke({
      method: "restartWithFormat",
      inputSchema: restartWithFormatRequestSchema,
      outputSchema: restartDownloadResponseSchema,
      payload
    }),
  getDownloadCommandLine: (payload: z.infer<typeof idRequestSchema>) =>
    safeInvoke({ method: "getDownloadCommandLine", inputSchema: idRequestSchema, outputSchema: downloadCommandLineResponseSchema, payload }),
  getStoredPreferences: () =>
    safeInvoke({
      method: "getStoredPreferences",
      inputSchema: voidSchema,
      outputSchema: preferencesSchema
    }),
  setStoredPreferences: (payload: z.infer<typeof preferencesPatchSchema>) =>
    safeInvoke({
      method: "setStoredPreferences",
      inputSchema: preferencesPatchSchema,
      outputSchema: preferencesSchema,
      payload
    }),
  getAutoStart: () =>
    safeInvoke({
      method: "getAutoStart",
      inputSchema: voidSchema,
      outputSchema: autoStartResponseSchema
    }),
  setAutoStart: (payload?: any) =>
    safeInvoke({
      method: "setAutoStart",
      inputSchema: z.any(),
      outputSchema: autoStartResponseSchema,
      payload
    }),
  readClipboardText: () =>
    safeInvoke({
      method: "readClipboardText",
      inputSchema: voidSchema,
      outputSchema: clipboardTextResponseSchema
    }),
  startClipboardWatch: (payload?: z.infer<typeof startClipboardWatchRequestSchema>) =>
    safeInvoke({
      method: "startClipboardWatch",
      inputSchema: startClipboardWatchRequestSchema,
      outputSchema: startClipboardWatchResponseSchema,
      payload
    }),
  stopClipboardWatch: (payload?: z.infer<typeof stopClipboardWatchRequestSchema>) =>
    safeInvoke({
      method: "stopClipboardWatch",
      inputSchema: stopClipboardWatchRequestSchema,
      outputSchema: startClipboardWatchResponseSchema,
      payload
    }),
  getBackgroundClipboardStatus: () =>
    safeInvoke({
      method: "getBackgroundClipboardStatus",
      inputSchema: voidSchema,
      outputSchema: backgroundClipboardStatusResponseSchema
    }),
  focusMainWindow: () =>
    safeInvoke({
      method: "focusMainWindow",
      inputSchema: voidSchema,
      outputSchema: focusMainResponseSchema
    }),
  openAppDataDir: () =>
    safeInvoke({
      method: "openAppDataDir",
      inputSchema: voidSchema,
      outputSchema: focusMainResponseSchema
    }),
  whenDoneStart: (payload: z.infer<typeof whenDoneStartRequestSchema>) =>
    safeInvoke({ method: "whenDoneStart", inputSchema: whenDoneStartRequestSchema, outputSchema: z.boolean(), payload }),
  whenDoneCancel: () => safeInvoke({ method: "whenDoneCancel", inputSchema: voidSchema, outputSchema: z.boolean() }),
  whenDoneNow: () => safeInvoke({ method: "whenDoneNow", inputSchema: voidSchema, outputSchema: z.boolean() }),
  timerStart: (payload: z.infer<typeof timerStartRequestSchema>) =>
    safeInvoke({ method: "timerStart", inputSchema: timerStartRequestSchema, outputSchema: z.number().int().nullable(), payload }),
  timerSetAction: (payload: z.infer<typeof timerSetActionRequestSchema>) =>
    safeInvoke({ method: "timerSetAction", inputSchema: timerSetActionRequestSchema, outputSchema: z.boolean(), payload }),
  // Start schedule (src-tauri/src/commands/schedule_commands.rs). A refused setting rejects with
  // Rust's reason: "same" | "noDays" | "range".
  startScheduleGet: () => safeInvoke({ method: "startScheduleGet", inputSchema: voidSchema, outputSchema: startScheduleSchema }),
  startScheduleSet: (payload: z.infer<typeof startScheduleSchema>) =>
    safeInvoke({ method: "startScheduleSet", inputSchema: startScheduleSchema, outputSchema: startScheduleSchema, payload }),
  startScheduleTrayHintShown: () =>
    safeInvoke({ method: "startScheduleTrayHintShown", inputSchema: voidSchema, outputSchema: z.null() }),
  downloadStartNow: (payload: { id: string }) =>
    safeInvoke({ method: "downloadStartNow", inputSchema: z.object({ id: z.string().min(1) }), outputSchema: z.boolean(), payload }),
  downloadGateGet: () => safeInvoke({ method: "downloadGateGet", inputSchema: voidSchema, outputSchema: gateViewSchema }),
  // Channel follow (src-tauri/src/commands/follow_commands.rs). Commands without an answer return null.
  followState: () => safeInvoke({ method: "followState", inputSchema: voidSchema, outputSchema: followStateSchema }),
  followProbe: (payload: { url: string; profileId: string }) =>
    safeInvoke({
      method: "followProbe",
      inputSchema: z.object({ url: z.string().min(1), profileId: z.string().min(1) }),
      outputSchema: followProbeSchema,
      payload
    }),
  followAdd: (payload: z.infer<typeof followAddRequestSchema>) =>
    safeInvoke({ method: "followAdd", inputSchema: followAddRequestSchema, outputSchema: z.object({ key: z.string() }), payload }),
  followRemove: (payload: { key: string }) =>
    safeInvoke({ method: "followRemove", inputSchema: z.object({ key: z.string().min(1) }), outputSchema: z.null(), payload }),
  followPause: (payload: { key: string; choice: z.infer<typeof pauseChoiceSchema> }) =>
    safeInvoke({
      method: "followPause",
      inputSchema: z.object({ key: z.string().min(1), choice: pauseChoiceSchema }),
      outputSchema: z.null(),
      payload
    }),
  followResume: (payload: { key: string }) =>
    safeInvoke({ method: "followResume", inputSchema: z.object({ key: z.string().min(1) }), outputSchema: z.null(), payload }),
  followDecide: (payload: { key: string; download: boolean }) =>
    safeInvoke({
      method: "followDecide",
      inputSchema: z.object({ key: z.string().min(1), download: z.boolean() }),
      outputSchema: z.null(),
      payload
    }),
  followSet: (payload: { key: string; patch: z.infer<typeof channelPatchSchema> }) =>
    safeInvoke({
      method: "followSet",
      inputSchema: z.object({ key: z.string().min(1), patch: channelPatchSchema }),
      outputSchema: z.null(),
      payload
    }),
  followInterval: (payload: { interval: z.infer<typeof followIntervalSchema> }) =>
    safeInvoke({
      method: "followInterval",
      inputSchema: z.object({ interval: followIntervalSchema }),
      outputSchema: z.null(),
      payload
    }),
  followCheckNow: () => safeInvoke({ method: "followCheckNow", inputSchema: voidSchema, outputSchema: z.null() }),
  followViewed: (payload: { key: string }) =>
    safeInvoke({ method: "followViewed", inputSchema: z.object({ key: z.string().min(1) }), outputSchema: z.null(), payload }),
  followRetry: (payload: { key: string; videoId: string }) =>
    safeInvoke({
      method: "followRetry",
      inputSchema: z.object({ key: z.string().min(1), videoId: z.string().min(1) }),
      outputSchema: z.null(),
      payload
    }),
  followTrayHintShown: () => safeInvoke({ method: "followTrayHintShown", inputSchema: voidSchema, outputSchema: z.null() }),
  followFollowedKey: (payload: { url: string }) =>
    safeInvoke({ method: "followFollowedKey", inputSchema: z.object({ url: z.string() }), outputSchema: z.string().nullable(), payload }),
  getDownloadMeta: (payload: z.infer<typeof downloadMetaRequestSchema>) =>
    safeInvoke({
      method: "getDownloadMeta",
      inputSchema: downloadMetaRequestSchema,
      outputSchema: downloadMetaResponseSchema,
      payload,
      transform: input => (typeof input === "string" ? input : input.id)
    })
};
