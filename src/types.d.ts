import type {
  StartDownloadResponse,
  DepsScanResult,
  DepsInstallOutcome,
  DepsProgress,
  ToolName,
  DownloadEventPayload,
  NotifyEventPayload,
  DownloadMetaResponse,
  AudioFormat,
  SettingsView,
  Profile,
  ProfilePatch,
  AppSettings,
  AppSettingsPatch,
  ImportPreview
} from "./lib/ipc/types";

export type DownloadFormat = "mp4" | AudioFormat;

/** Everything else about the download comes from the profile, in Rust. */
export interface DownloadPayload {
  id?: string;
  url: string;
  profileId: string;
}

export interface DownloadProgress {
  id: string;
  percent?: number;
  eta?: string;
  speed?: string;
  totalSize?: string;
  elapsed?: string;
}

export interface DownloadItem extends DownloadProgress {
  url: string;
  status:
    | "pending"
    | "started"
    | "downloading"
    | "processing"
    | "completed"
    | "error"
    | "paused"
    | "metadata"
    | "queued"
    | "cancelled";
  format: DownloadFormat;
  quality: string;
  title: string;
  outputDir?: string;
  /** The profile the card's first try used; a retry of a never-started card reuses it. */
  profileId?: string;
  /** The format window's choice the card runs with; a restart with nothing frozen starts with it again. */
  formatChoice?: import("./lib/ipc/types").FormatChoice;
  /** "Pick parts": the chapters/ranges the card downloads, each as its own file. */
  sections?: import("./lib/ipc/types").SectionsChoice;
  localPath?: string;
  /** "archive": skipped because the download archive already lists the video (no file). */
  skipped?: string;
  /** "TV'de oynasın" was on and ffprobe found a file a TV may not open (the card's note). */
  tvWarn?: boolean;
  /** "Try without downloading": yt-dlp ran with --simulate; no file. Restart repeats the trial. */
  dryRun?: boolean;
  thumb?: string | null;
  error?: string;
  /** yt-dlp's or Rust's own error line, kept so the message can be read again (see startDownload). */
  rawError?: string;
  componentIssue?: "ytdlp" | "deno" | "ffmpeg";
  /** The browser whose cookies the card's current run sends; absent when it sends none. */
  cookiesBrowser?: import("./lib/ipc/types").CookieBrowser;
  /** The failure is a login wall or bot check that "Retry with cookies" may get past. */
  cookieRetry?: boolean;
  /** The failure is a missing format: "Pick a format" opens the format window for the card. */
  formatPick?: boolean;
  /** The failure is a site change ArcFall's own yt-dlp may follow once updated: "Update and retry". */
  ytdlpUpdate?: boolean;
  paused?: boolean;
}

export interface IpcDebugState {
  trustedIds: number[];
  blockedAttempts: Array<{
    senderId: number | null;
    channel: string;
    time: string;
  }>;
  channelCounters: Record<string, number>;
  renderer: {
    windowId: number | null;
    trusted: boolean;
  };
}

export interface ArcFallAPI {
  selectOutput: () => Promise<string | null>;
  startDownload: (payload: DownloadPayload) => Promise<StartDownloadResponse>;
  cancelDownload: (payload: { id: string } | string) => Promise<boolean>;
  pauseDownload: (payload: { id: string } | string) => Promise<boolean>;
  resumeDownload: (payload: { id: string } | string) => Promise<boolean>;
  getLogs: (payload: { id: string } | string) => Promise<{ lines: string[] }>;
  openLogWindow: (payload: { id: string } | string) => Promise<boolean>;
  getDownloadMeta: (payload: { id: string } | string) => Promise<DownloadMetaResponse>;
  getVersion: () => Promise<string>;
  scanDependencies: (payload?: { forceUpdateCheck?: boolean }) => Promise<DepsScanResult>;
  installDependencies: (payload: { tools: ToolName[] }) => Promise<DepsInstallOutcome[]>;
  cancelDependencyInstall: () => Promise<boolean>;
  getDependencySizes: (payload: { tools: ToolName[] }) => Promise<Record<string, number>>;
  onDependencyProgress: (listener: (data: DepsProgress) => void) => () => void;
  whenDoneStart: (payload: { action: "sleep" | "shutdown" }) => Promise<boolean>;
  whenDoneCancel: () => Promise<boolean>;
  whenDoneNow: () => Promise<boolean>;
  onWhenDoneTick: (listener: (data: unknown) => void) => () => void;
  onWhenDoneResult: (listener: (data: unknown) => void) => () => void;
  windowAction: (action?: "minimize" | "maximize" | "close") => Promise<boolean>;
  openPath: (target: { path: string }) => Promise<boolean>;
  revealPath: (target: { path: string }) => Promise<boolean>;
  deletePath: (target: { path: string }) => Promise<"deleted" | "inUse" | "failed">;
  getDefaultOutput: () => Promise<string>;
  pathExists: (payload: { path: string }) => Promise<boolean>;
  yearStatsRecord: (payload: { id: string; year: number }) => Promise<boolean>;
  yearStatsGet: (payload: { year: number }) => Promise<{ files: number; bytes: number }>;
  getSettings: () => Promise<SettingsView>;
  updateProfile: (payload: { id: string; patch: ProfilePatch }) => Promise<Profile>;
  setProfileSecret: (payload: {
    id: string;
    field: import("./lib/ipc/types").SecretField;
    value: string;
  }) => Promise<SettingsView>;
  setProfileDanger: (payload: {
    id: string;
    field: import("./lib/ipc/types").DangerField;
    value: string | boolean;
  }) => Promise<import("./lib/ipc/types").DangerOutcome>;
  dismissSecretsLost: () => Promise<SettingsView>;
  setProfileOutputDir: (payload: { id: string; path: string }) => Promise<Profile>;
  profileOutputTemplate: (payload: { id: string }) => Promise<string>;
  customTemplatePreview: (payload: { text: string }) => Promise<import("./lib/ipc/types").CustomTemplatePreview>;
  fileNameCheck: (payload: { fileName: import("./lib/ipc/types").Section[] }) => Promise<import("./lib/ipc/types").TemplateError | null>;
  pickProfileFile: (payload: { id: string; which: "cookieFile" | "archiveFile" }) => Promise<Profile | null>;
  clearProfileFile: (payload: { id: string; which: "cookieFile" | "archiveFile" }) => Promise<Profile>;
  createProfile: (payload: { name: string; copyFrom?: string }) => Promise<Profile>;
  renameProfile: (payload: { id: string; name: string }) => Promise<Profile>;
  deleteProfile: (payload: { id: string }) => Promise<SettingsView>;
  setActiveProfile: (payload: { id: string }) => Promise<void>;
  updateAppSettings: (patch: AppSettingsPatch) => Promise<AppSettings>;
  exportProfiles: (payload: { ids: string[] }) => Promise<boolean>;
  importProfilesPick: () => Promise<ImportPreview | null>;
  importProfilesConfirm: (payload: {
    token: string;
    picks: import("./lib/ipc/types").DangerPick[];
  }) => Promise<import("./lib/ipc/types").DangerOutcome>;
  restartDownload: (payload: { id: string } | string) => Promise<{ id: string; title?: string | null } | null>;
  restartWithBrowserCookies: (payload: {
    id: string;
    profileId: string;
    browser?: Exclude<import("./lib/ipc/types").CookieBrowser, "none">;
  }) => Promise<{ browser: Exclude<import("./lib/ipc/types").CookieBrowser, "none">; job: { id: string; title?: string | null } | null }>;
  listFormats: (payload: { url: string; profileId: string }) => Promise<import("./lib/ipc/types").FormatsAnswer>;
  restartWithFormat: (payload: {
    id: string;
    formatId: string;
    convert: boolean;
    container: string;
    audioOnly?: boolean;
    label: string;
  }) => Promise<{ id: string; title?: string | null } | null>;
  getDownloadCommandLine: (payload: { id: string } | string) => Promise<string | null>;
  getStoredPreferences: () => Promise<import("./lib/ipc/types").Preferences>;
  setStoredPreferences: (patch: import("./lib/ipc/types").PreferencesPatch) => Promise<import("./lib/ipc/types").Preferences>;
  getAutoStart: () => Promise<boolean>;
  setAutoStart: (payload: { value: boolean }) => Promise<boolean>;
  readClipboardText: () => Promise<string | null>;
  startClipboardWatch: (payload?: { whitelist?: string[]; source?: string }) => Promise<boolean>;
  stopClipboardWatch: (payload?: { source?: string }) => Promise<boolean>;
  getBackgroundClipboardStatus: () => Promise<{ enabled: boolean }>;
  focusMainWindow: () => Promise<boolean>;
  openAppDataDir: () => Promise<boolean>;
  onClipboard: (listener: (url: string) => void) => () => void;
  onClipboardStatus: (listener: (enabled: boolean) => void) => () => void;
  onDownload: (channel: string, listener: (data: DownloadEventPayload) => void) => () => void;
  onNotify: (listener: (data: NotifyEventPayload) => void) => () => void;
  getIpcDebugState?: () => Promise<IpcDebugState>;
}

declare global {
  interface Window {
    arcfallAPI?: ArcFallAPI;
  }
}
