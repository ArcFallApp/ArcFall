import { contract, subscribeWhenDoneTick, subscribeWhenDoneResult, subscribeWhenDoneExpired, subscribeDownload, subscribeNotify, DownloadEventChannel, subscribeClipboard, subscribeClipboardStatus, subscribeDependencyProgress, subscribeFollowChanged, subscribeGate, subscribeScheduleChanged, subscribeAppUpdateProgress } from "./contract";
import type { ChannelPatch, FollowAddRequest, FollowInterval, FollowProbe, FollowState, PauseChoice } from "../../features/follow/types";
import {
  CookieBrowser,
  StartDownloadRequest,
  StartDownloadResponse,
  DownloadEventPayload,
  NotifyEventPayload,
  DownloadMetaResponse,
  DownloadMetaRequest,
  Preferences,
  PreferencesPatch,
  ToolName,
  DepsScanResult,
  AppUpdateInfo,
  AppUpdateProgress,
  DepsInstallOutcome,
  DepsProgress,
  SettingsView,
  SecretField,
  DangerField,
  DangerPick,
  DangerOutcome,
  Profile,
  ProfileFile,
  ProfilePatch,
  AppSettings,
  AppSettingsPatch,
  ImportPreview,
  UrlRule,
  UrlRulePatch,
  UrlRuleMatch,
  AddUrlRuleInput,
  FormatsAnswer,
  type CustomTemplatePreview,
  type Section,
  type TemplateError,
  type PowerAction,
  type WhenDoneTick,
  type WhenDoneResult,
  type StartSchedule,
  type GateView,
} from "./types";

type WindowAction = "minimize" | "maximize" | "close" | "quit";

/** Channel follow: Rust keeps follow.json, checks the channels and starts their downloads. */
export interface FollowApi {
  state(): Promise<FollowState>;
  /** The add window's look-up: name, site, video count; whether the profile's file name already
   *  makes a folder; whether the channel is followed already. */
  probe(payload: { url: string; profileId: string }): Promise<FollowProbe>;
  add(payload: FollowAddRequest): Promise<{ key: string }>;
  remove(payload: { key: string }): Promise<null>;
  pause(payload: { key: string; choice: PauseChoice }): Promise<null>;
  /** Checks the channel at once; what came out while paused waits for `decide`. */
  resume(payload: { key: string }): Promise<null>;
  decide(payload: { key: string; download: boolean }): Promise<null>;
  set(payload: { key: string; patch: ChannelPatch }): Promise<null>;
  interval(payload: { interval: FollowInterval }): Promise<null>;
  checkNow(): Promise<null>;
  /** The channel page was opened: its "N new" goes. */
  viewed(payload: { key: string }): Promise<null>;
  retry(payload: { key: string; videoId: string }): Promise<null>;
  trayHintShown(): Promise<null>;
  /** The followed channel a link points at (by address, YouTube id or handle), or null. */
  followedKey(payload: { url: string }): Promise<string | null>;
  /** Rust changed the follow state. */
  onChanged(handler: () => void): () => void;
}

export interface IpcApi {
  selectOutput(): Promise<string | null>;
  startDownload(payload: StartDownloadRequest): Promise<StartDownloadResponse>;
  cancelDownload(payload: { id: string }): Promise<boolean>;
  pauseDownload(payload: { id: string }): Promise<boolean>;
  resumeDownload(payload: { id: string }): Promise<boolean>;
  /** The card was removed: Rust drops the job's status, log and frozen copy (refused while it runs). */
  forgetDownload(payload: { id: string }): Promise<boolean>;
  getLogs(payload: { id: string }): Promise<{ lines: string[]; meta?: any | null }>;
  openLogWindow(payload: { id: string }): Promise<boolean>;
  getDownloadMeta(payload: DownloadMetaRequest): Promise<DownloadMetaResponse>;
  getVersion(): Promise<string>;
  scanDependencies(payload: { forceUpdateCheck?: boolean }): Promise<DepsScanResult>;
  installDependencies(payload: { tools: ToolName[] }): Promise<DepsInstallOutcome[]>;
  cancelDependencyInstall(): Promise<boolean>;
  /** null when there is nothing newer (or the startup check was not due / is switched off). */
  appUpdateCheck(payload: { force?: boolean }): Promise<AppUpdateInfo | null>;
  /** Resolves only if the installer could not be handed over; rejects with the error code. */
  appUpdateInstall(): Promise<null>;
  appUpdateCancel(): Promise<boolean>;
  onAppUpdateProgress(handler: (payload: AppUpdateProgress) => void): () => void;
  getDependencySizes(payload: { tools: ToolName[] }): Promise<Record<string, number>>;
  onDependencyProgress(handler: (payload: DepsProgress) => void): () => void;
  /** "close" follows the close-to-tray setting; "quit" always exits. */
  windowAction(payload?: { action?: WindowAction } | WindowAction): Promise<boolean>;
  openPath(payload: { path: string }): Promise<boolean>;
  revealPath(payload: { path: string }): Promise<boolean>;
  deletePath(payload: { path: string }): Promise<"deleted" | "inUse" | "failed">;
  getDefaultOutput(): Promise<string>;
  pathExists(payload: { path: string }): Promise<boolean>;
  yearStatsRecord(payload: { id: string; year: number }): Promise<boolean>;
  yearStatsGet(payload: { year: number }): Promise<{ files: number; bytes: number }>;
  // Settings and profiles: every write throws on failure instead of returning false.
  getSettings(): Promise<SettingsView>;
  updateProfile(payload: { id: string; patch: ProfilePatch }): Promise<Profile>;
  /** Writes one profile secret (empty = clear); the only path for them. */
  setProfileSecret(payload: { id: string; field: SecretField; value: string }): Promise<SettingsView>;
  setProfileDanger(payload: { id: string; field: DangerField; value: string | boolean }): Promise<DangerOutcome>;
  /** Hides the "saved secrets were lost" banner for good. */
  dismissSecretsLost(): Promise<SettingsView>;
  /** `path` must come from `selectOutput` (or be the profile's current folder). */
  setProfileOutputDir(payload: { id: string; path: string }): Promise<Profile>;
  /** The yt-dlp -o template Rust builds from the profile's stored file name (the `</>` view). */
  profileOutputTemplate(payload: { id: string }): Promise<string>;
  customTemplatePreview(payload: { text: string }): Promise<CustomTemplatePreview>;
  fileNameCheck(payload: { fileName: Section[] }): Promise<TemplateError | null>;
  /** Rust opens the native dialog and stores the pick; `null` when cancelled. */
  pickProfileFile(payload: { id: string; which: ProfileFile }): Promise<Profile | null>;
  clearProfileFile(payload: { id: string; which: ProfileFile }): Promise<Profile>;
  createProfile(payload: { name: string; copyFrom?: string }): Promise<Profile>;
  renameProfile(payload: { id: string; name: string }): Promise<Profile>;
  deleteProfile(payload: { id: string }): Promise<SettingsView>;
  setActiveProfile(payload: { id: string }): Promise<void>;
  updateAppSettings(patch: AppSettingsPatch): Promise<AppSettings>;
  /** `false` when the save dialog was cancelled. */
  exportProfiles(payload: { ids: string[] }): Promise<boolean>;
  /** `null` when the file dialog was cancelled. */
  importProfilesPick(): Promise<ImportPreview | null>;
  importProfilesConfirm(payload: { token: string; picks: DangerPick[] }): Promise<DangerOutcome>;
  /** The rule a link would use and its profile; `null` when none applies. While Smart Mode is off
   * that is always `null`, unless `ignoreSwitch` (the Settings test field). */
  matchUrlRule(payload: { url: string; ignoreSwitch: boolean }): Promise<UrlRuleMatch | null>;
  addUrlRule(payload: AddUrlRuleInput): Promise<UrlRule>;
  updateUrlRule(payload: { id: string; patch: UrlRulePatch }): Promise<UrlRule>;
  removeUrlRule(payload: { id: string }): Promise<SettingsView>;
  moveUrlRule(payload: { id: string; up: boolean }): Promise<SettingsView>;
  /** Music sites → a profile named `profileName` (made with audio only when it does not exist). */
  addMusicPreset(payload: { profileName: string }): Promise<SettingsView>;
  /** Starts a download again with the settings it first ran with; `null` when none are known
   * (its start failed, or after a relaunch). */
  restartDownload(payload: { id: string }): Promise<{ id: string; title?: string | null } | null>;
  /** Turns browser cookies on in the job's own profile, then restarts its frozen copy with them.
   * `browser` is the one now sent; `job` is null when nothing is frozen (start the URL fresh with
   * that profile). */
  restartWithBrowserCookies(payload: {
    id: string;
    profileId: string;
    browser?: Exclude<CookieBrowser, "none">;
  }): Promise<{ browser: Exclude<CookieBrowser, "none">; job: { id: string; title?: string | null } | null }>;
  /** A link's formats for the format window (a playlist/channel answers `{ kind: "playlist" }`). */
  listFormats(payload: { url: string; profileId: string }): Promise<FormatsAnswer>;
  /** Restarts a failed job with the settings it ran with and a newly chosen format; `null` when
   * nothing is frozen for the id (start the URL fresh with the choice). */
  restartWithFormat(payload: {
    id: string;
    formatId: string;
    convert: boolean;
    container: string;
    audioOnly?: boolean;
    label: string;
  }): Promise<{ id: string; title?: string | null } | null>;
  /** The yt-dlp command line a download ran with; `null` when it is not known (e.g. after a relaunch). */
  getDownloadCommandLine(payload: { id: string }): Promise<string | null>;
  getStoredPreferences(): Promise<Preferences>;
  setStoredPreferences(patch: PreferencesPatch): Promise<Preferences>;
  /** "Start with Windows" (HKCU Run value); `setAutoStart` returns the value read back. */
  getAutoStart(): Promise<boolean>;
  setAutoStart(payload: { value: boolean }): Promise<boolean>;
  readClipboardText(): Promise<string | null>;
  startClipboardWatch(payload?: { whitelist?: string[]; source?: string }): Promise<boolean>;
  stopClipboardWatch(payload?: { source?: string }): Promise<boolean>;
  getBackgroundClipboardStatus(): Promise<{ enabled: boolean }>;
  focusMainWindow(): Promise<boolean>;
  /** Opens the app's own data folder (logs, settings, components). */
  openAppDataDir(): Promise<boolean>;
  /** "When done": starts Rust's 60 s countdown (window comes forward), then sleeps or shuts down. */
  whenDoneStart(payload: { action: PowerAction }): Promise<boolean>;
  whenDoneCancel(): Promise<boolean>;
  /** "Do it now": runs the running countdown's action at once. */
  whenDoneNow(): Promise<boolean>;
  onWhenDoneTick(handler: (payload: WhenDoneTick) => void): () => void;
  onWhenDoneResult(handler: (payload: WhenDoneResult) => void): () => void;
  /** Top-bar timer: `action` in `minutes` by the wall clock; resolves to its end (ms since the
   *  epoch), or null when the app did not set it. */
  timerStart(payload: { action: PowerAction; minutes: number }): Promise<number | null>;
  /** Sleep <-> Shut down on a set timer; its end stays. */
  timerSetAction(payload: { action: PowerAction }): Promise<boolean>;
  /** The timer (or countdown) ran out while the machine slept and was dropped. */
  onWhenDoneExpired(handler: () => void): () => void;
  onClipboard(handler: (url: string) => void): () => void;
  onClipboardStatus(handler: (enabled: boolean) => void): () => void;
  onDownload(event: DownloadEventChannel, handler: (payload: DownloadEventPayload) => void): () => void;
  onNotify(handler: (payload: NotifyEventPayload) => void): () => void;
  follow: FollowApi;
  /** Start schedule: the saved setting ("Hemen | Bir kez | Her gün"). */
  startScheduleGet(): Promise<StartSchedule>;
  /** Saves and applies it; rejects with "same" | "noDays" | "range" when refused. */
  startScheduleSet(schedule: StartSchedule): Promise<StartSchedule>;
  startScheduleTrayHintShown(): Promise<null>;
  /** "Şimdi indir": this job starts whatever the gate says; false when it waits nowhere. */
  downloadStartNow(payload: { id: string }): Promise<boolean>;
  downloadGateGet(): Promise<GateView>;
  onGate(handler: (gate: GateView) => void): () => void;
  /** Rust changed the setting itself ("Bir kez" came due and is now "Hemen"). */
  onScheduleChanged(handler: (schedule: StartSchedule) => void): () => void;
}

export const ipc: IpcApi = {
  selectOutput: () => contract.selectOutput(),
  startDownload: payload => contract.startDownload(payload),
  cancelDownload: payload => contract.cancelDownload(payload),
  pauseDownload: payload => contract.pauseDownload(payload),
  resumeDownload: payload => contract.resumeDownload(payload),
  forgetDownload: payload => contract.forgetDownload(payload),
  getLogs: payload => contract.getLogs(payload),
  openLogWindow: payload => contract.openLogWindow(payload),
  getDownloadMeta: payload => contract.getDownloadMeta(payload as any),
  getVersion: () => contract.getVersion(),
  scanDependencies: payload => contract.scanDependencies(payload),
  installDependencies: payload => contract.installDependencies(payload),
  cancelDependencyInstall: () => contract.cancelDependencyInstall(),
  appUpdateCheck: payload => contract.appUpdateCheck(payload),
  appUpdateInstall: () => contract.appUpdateInstall(),
  appUpdateCancel: () => contract.appUpdateCancel(),
  onAppUpdateProgress: handler => subscribeAppUpdateProgress(handler),
  getDependencySizes: payload => contract.getDependencySizes(payload),
  onDependencyProgress: handler => subscribeDependencyProgress(handler),
  windowAction: payload => contract.windowAction(payload as any),
  openPath: payload => contract.openPath(payload),
  revealPath: payload => contract.revealPath(payload),
  deletePath: payload => contract.deletePath(payload),
  getDefaultOutput: () => contract.getDefaultOutput(),
  pathExists: payload => contract.pathExists(payload),
  yearStatsRecord: payload => contract.yearStatsRecord(payload),
  yearStatsGet: payload => contract.yearStatsGet(payload),
  getSettings: () => contract.getSettings(),
  updateProfile: payload => contract.updateProfile(payload),
  setProfileSecret: payload => contract.setProfileSecret(payload),
  setProfileDanger: payload => contract.setProfileDanger(payload),
  dismissSecretsLost: () => contract.dismissSecretsLost(),
  setProfileOutputDir: payload => contract.setProfileOutputDir(payload),
  profileOutputTemplate: payload => contract.profileOutputTemplate(payload),
  customTemplatePreview: payload => contract.customTemplatePreview(payload),
  fileNameCheck: payload => contract.fileNameCheck(payload),
  pickProfileFile: payload => contract.pickProfileFile(payload),
  clearProfileFile: payload => contract.clearProfileFile(payload),
  createProfile: payload => contract.createProfile(payload),
  renameProfile: payload => contract.renameProfile(payload),
  deleteProfile: payload => contract.deleteProfile(payload),
  setActiveProfile: async payload => {
    await contract.setActiveProfile(payload);
  },
  updateAppSettings: patch => contract.updateAppSettings(patch),
  exportProfiles: payload => contract.exportProfiles(payload),
  importProfilesPick: () => contract.importProfilesPick(),
  importProfilesConfirm: payload => contract.importProfilesConfirm(payload),
  matchUrlRule: payload => contract.matchUrlRule(payload),
  addUrlRule: payload => contract.addUrlRule(payload),
  updateUrlRule: payload => contract.updateUrlRule(payload),
  removeUrlRule: payload => contract.removeUrlRule(payload),
  moveUrlRule: payload => contract.moveUrlRule(payload),
  addMusicPreset: payload => contract.addMusicPreset(payload),
  restartDownload: payload => contract.restartDownload(payload),
  restartWithBrowserCookies: payload => contract.restartWithBrowserCookies(payload),
  listFormats: payload => contract.listFormats(payload),
  restartWithFormat: payload => contract.restartWithFormat(payload),
  getDownloadCommandLine: payload => contract.getDownloadCommandLine(payload),
  getStoredPreferences: () => contract.getStoredPreferences(),
  setStoredPreferences: patch => contract.setStoredPreferences(patch),
  getAutoStart: () => contract.getAutoStart(),
  setAutoStart: payload => contract.setAutoStart(payload),
  readClipboardText: () => contract.readClipboardText(),
  startClipboardWatch: payload => contract.startClipboardWatch(payload as any),
  stopClipboardWatch: payload => contract.stopClipboardWatch(payload as any),
  getBackgroundClipboardStatus: () => contract.getBackgroundClipboardStatus(),
  focusMainWindow: () => contract.focusMainWindow(),
  openAppDataDir: () => contract.openAppDataDir(),
  whenDoneStart: payload => contract.whenDoneStart(payload),
  whenDoneCancel: () => contract.whenDoneCancel(),
  whenDoneNow: () => contract.whenDoneNow(),
  onWhenDoneTick: handler => subscribeWhenDoneTick(handler),
  onWhenDoneResult: handler => subscribeWhenDoneResult(handler),
  timerStart: payload => contract.timerStart(payload),
  timerSetAction: payload => contract.timerSetAction(payload),
  onWhenDoneExpired: handler => subscribeWhenDoneExpired(handler),
  onClipboard: handler => subscribeClipboard(handler),
  onClipboardStatus: handler => subscribeClipboardStatus(handler),
  onDownload: (event, handler) => subscribeDownload(event, handler),
  onNotify: handler => subscribeNotify(handler),
  follow: {
    state: () => contract.followState(),
    probe: payload => contract.followProbe(payload),
    add: payload => contract.followAdd(payload),
    remove: payload => contract.followRemove(payload),
    pause: payload => contract.followPause(payload),
    resume: payload => contract.followResume(payload),
    decide: payload => contract.followDecide(payload),
    set: payload => contract.followSet(payload),
    interval: payload => contract.followInterval(payload),
    checkNow: () => contract.followCheckNow(),
    viewed: payload => contract.followViewed(payload),
    retry: payload => contract.followRetry(payload),
    trayHintShown: () => contract.followTrayHintShown(),
    followedKey: payload => contract.followFollowedKey(payload),
    onChanged: handler => subscribeFollowChanged(handler)
  },
  startScheduleGet: () => contract.startScheduleGet(),
  startScheduleSet: schedule => contract.startScheduleSet(schedule),
  startScheduleTrayHintShown: () => contract.startScheduleTrayHintShown(),
  downloadStartNow: payload => contract.downloadStartNow(payload),
  downloadGateGet: () => contract.downloadGateGet(),
  onGate: handler => subscribeGate(handler),
  onScheduleChanged: handler => subscribeScheduleChanged(handler)
};

export type { DownloadEventPayload, NotifyEventPayload, DownloadEventChannel };
