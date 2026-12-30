import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// Outside the Tauri webview (plain `npm run dev:renderer` in a browser) there is no backend:
// window.arcfallAPI stays unset and src/lib/ipc/contract.ts falls back to its no-op stubs.
const isTauri = () => "__TAURI_INTERNALS__" in window;

// onDownload only subscribes to these channels.
const DOWNLOAD_EVENTS = [
  "download:progress",
  "download:complete",
  "download:error",
  "download:status",
  "download:log",
];

// The contract's on*() helpers return a synchronous unsubscribe function, but Tauri's `listen`
// resolves its unlisten function asynchronously. This keeps the synchronous contract: calling the
// returned function before `listen` resolves still removes the listener once it does.
function subscribe(channel: string, listener: (data: unknown) => void): () => void {
  let unlisten: UnlistenFn | null = null;
  let cancelled = false;
  listen(channel, (event) => listener(event.payload))
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch((err) => console.warn(`[tauriBridge] listen failed for ${channel}`, err));
  return () => {
    cancelled = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

// Every id-taking method accepts either `{ id }` or the bare id.
const idOf = (payload: any) => payload?.id ?? payload;

const CONSOLE_METHODS = ["debug", "log", "info", "warn", "error"] as const;

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

// Console calls and uncaught errors are forwarded to `log_renderer` so they land in main.log
// (WebView2 has no console-message hook); the line format lives in src-tauri/src/window/renderer_log.rs.
function forwardConsoleToBackend() {
  const w = window as any;
  if (w.__arcfallConsoleForwarded) return; // once per window, even if this module is re-run (HMR)
  w.__arcfallConsoleForwarded = true;
  let forwarding = false;
  let disabled = false;
  const send = (level: string, message: string, source: string) => {
    if (forwarding || disabled) return; // a console call made while sending must not loop back
    forwarding = true;
    try {
      invoke("log_renderer", { level, message, source }).catch(() => {
        disabled = true; // IPC is broken: stop instead of failing on every console call
      });
    } finally {
      forwarding = false;
    }
  };

  for (const method of CONSOLE_METHODS) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      send(method, args.map(formatConsoleArg).join(" "), "console");
    };
  }

  window.addEventListener("error", (event) => {
    const where = event.filename ? `${event.filename}:${event.lineno}` : "window.onerror";
    send("error", event.error ? formatConsoleArg(event.error) : event.message, where);
  });
  window.addEventListener("unhandledrejection", (event) => {
    send("error", `Unhandled rejection: ${formatConsoleArg(event.reason)}`, "unhandledrejection");
  });
}

// Installs window.arcfallAPI — the method names and payload-unwrapping conventions
// (`value?.path ?? value`, etc.) the frontend's IPC contract (src/lib/ipc/contract.ts) calls.
export function installTauriBridge() {
  if (!isTauri()) return;

  forwardConsoleToBackend();

  (window as any).arcfallAPI = {
    getVersion: () => invoke<string>("get_app_version"),

    // Settings and profiles (src-tauri/src/commands/settings_commands.rs)
    getSettings: () => invoke("settings_get"),
    updateProfile: (p: any) => invoke("profile_update", { id: p.id, patch: p.patch }),
    setProfileSecret: (p: any) => invoke("profile_set_secret", { id: p.id, field: p.field, value: p.value }),
    setProfileDanger: (p: any) => invoke("profile_set_danger", { id: p.id, field: p.field, value: p.value }),
    dismissSecretsLost: () => invoke("secrets_dismiss_lost"),
    profileOutputTemplate: (p: any) => invoke<string>("profile_output_template", { id: p.id }),
    customTemplatePreview: (p: any) => invoke("custom_template_preview", { text: p.text }),
    fileNameCheck: (p: any) => invoke("file_name_check", { fileName: p.fileName }),
    setProfileOutputDir: (p: any) => invoke("profile_set_output_dir", { id: p.id, path: p.path }),
    pickProfileFile: (p: any) => invoke("profile_pick_file", { id: p.id, which: p.which }),
    clearProfileFile: (p: any) => invoke("profile_clear_file", { id: p.id, which: p.which }),
    createProfile: (p: any) => invoke("profile_create", { name: p.name, copyFrom: p.copyFrom ?? null }),
    renameProfile: (p: any) => invoke("profile_rename", { id: p.id, name: p.name }),
    deleteProfile: (p: any) => invoke("profile_delete", { id: p.id }),
    setActiveProfile: (p: any) => invoke("profile_set_active", { id: p.id }),
    updateAppSettings: (patch: any) => invoke("app_settings_update", { patch }),
    exportProfiles: (p: any) => invoke<boolean>("profiles_export", { ids: p.ids }),
    importProfilesPick: () => invoke("profiles_import_pick"),
    importProfilesConfirm: (p: any) => invoke("profiles_import_confirm", { token: p.token, picks: p.picks }),
    // Smart Mode rules
    matchUrlRule: (p: any) => invoke("url_rule_match", { url: p.url, ignoreSwitch: p.ignoreSwitch }),
    addUrlRule: (p: any) =>
      invoke("url_rule_add", { label: p.label, pattern: p.pattern, kind: p.kind, profileId: p.profileId }),
    updateUrlRule: (p: any) => invoke("url_rule_update", { id: p.id, patch: p.patch }),
    removeUrlRule: (p: any) => invoke("url_rule_remove", { id: p.id }),
    moveUrlRule: (p: any) => invoke("url_rule_move", { id: p.id, up: p.up }),
    addMusicPreset: (p: any) => invoke("url_rules_add_music_preset", { profileName: p.profileName }),

    // store:* — other persisted values (store.json)
    getAutoStart: () => invoke<boolean>("get_autostart"),
    setAutoStart: (value: any) => invoke<boolean>("set_autostart", { value: Boolean(value?.value ?? value) }),
    getStoredPreferences: () => invoke("get_stored_preferences"),
    setStoredPreferences: (value: any) => invoke("set_stored_preferences", { value }),

    // dialog:selectOutput — native folder picker (Rust, tauri-plugin-dialog); cancel → null.
    selectOutput: () => invoke<string | null>("select_output"),

    // path:* — every path is checked against the allowed roots in Rust
    getDefaultOutput: () => invoke<string>("get_default_output"),
    pathExists: (target: any) => invoke<boolean>("path_exists", { path: target?.path ?? target }),
    // yearStats:* — the local count behind Türük's New Year summary
    yearStatsRecord: (p: any) => invoke<boolean>("year_stats_record", { id: p?.id, year: p?.year }),
    yearStatsGet: (p: any) => invoke<{ files: number; bytes: number }>("year_stats_get", { year: p?.year }),
    openPath: (target: any) => invoke<boolean>("open_path", { path: target?.path ?? target }),
    revealPath: (target: any) => invoke<boolean>("reveal_path", { path: target?.path ?? target }),
    deletePath: (target: any) => invoke<"deleted" | "inUse" | "failed">("delete_path", { path: target?.path ?? target }),

    // download:* / log:get
    startDownload: (payload: any) => invoke("start_download", { payload }),
    cancelDownload: (payload: any) => invoke<boolean>("cancel_download", { id: idOf(payload) }),
    pauseDownload: (payload: any) => invoke<boolean>("pause_download", { id: idOf(payload) }),
    resumeDownload: (payload: any) => invoke<boolean>("resume_download", { id: idOf(payload) }),
    forgetDownload: (payload: any) => invoke<boolean>("forget_download", { id: idOf(payload) }),
    getLogs: (payload: any) => invoke("get_logs", { id: idOf(payload) }),
    getDownloadMeta: (id: any) => invoke("get_download_meta", { id }),
    restartDownload: (payload: any) => invoke("restart_download", { id: idOf(payload) }),
    restartWithBrowserCookies: (p: any) =>
      invoke("restart_with_browser_cookies", { id: p.id, profileId: p.profileId, browser: p.browser ?? null }),
    listFormats: (p: any) => invoke("list_formats", { url: p.url, profileId: p.profileId }),
    restartWithFormat: (p: any) =>
      invoke("restart_with_format", {
        id: p.id,
        formatId: p.formatId,
        convert: p.convert,
        container: p.container,
        audioOnly: p.audioOnly ?? false,
        label: p.label
      }),
    getDownloadCommandLine: (payload: any) => invoke<string | null>("download_command_line", { id: idOf(payload) }),

    // deps:* — yt-dlp / Deno / ffmpeg scan and verified install
    scanDependencies: (payload?: any) =>
      invoke("deps_scan", { forceUpdateCheck: payload?.forceUpdateCheck ?? null }),
    installDependencies: (payload: any) => invoke("deps_install", { tools: payload?.tools ?? [] }),
    cancelDependencyInstall: () => invoke<boolean>("deps_cancel_install"),
    getDependencySizes: (payload: any) => invoke("deps_sizes", { tools: payload?.tools ?? [] }),
    onDependencyProgress: (listener: (data: unknown) => void) => subscribe("deps:progress", listener),

    // ArcFall's own update (commands/update_commands.rs)
    appUpdateCheck: (payload?: any) => invoke("app_update_check", { force: payload?.force ?? null }),
    appUpdateInstall: () => invoke("app_update_install"),
    appUpdateCancel: () => invoke<boolean>("app_update_cancel"),
    onAppUpdateProgress: (listener: (data: unknown) => void) => subscribe("app-update:progress", listener),
    // log:openWindow — an empty id opens nothing and returns false.
    openLogWindow: (payload: any) => {
      const id = idOf(payload);
      return invoke<boolean>("open_log_window", { id: id ? String(id) : null });
    },
    onDownload: (channel: string, listener: (data: unknown) => void) => {
      if (!DOWNLOAD_EVENTS.includes(channel)) return () => {};
      return subscribe(channel, listener);
    },
    onNotify: (listener: (data: unknown) => void) => subscribe("notify", listener),

    // Start schedule (src-tauri/src/commands/schedule_commands.rs)
    startScheduleGet: () => invoke("start_schedule_get"),
    startScheduleSet: (schedule: any) => invoke("start_schedule_set", { schedule }),
    startScheduleTrayHintShown: () => invoke("start_schedule_tray_hint_shown"),
    downloadStartNow: (p: any) => invoke<boolean>("download_start_now", { id: p.id }),
    downloadGateGet: () => invoke("download_gate_get"),
    onGate: (listener: (data: unknown) => void) => subscribe("download:gate", listener),
    onScheduleChanged: (listener: (data: unknown) => void) => subscribe("schedule:changed", listener),

    // Channel follow (src-tauri/src/commands/follow_commands.rs)
    followState: () => invoke("follow_state"),
    followProbe: (p: any) => invoke("follow_probe", { url: p.url, profileId: p.profileId }),
    followAdd: (request: any) => invoke("follow_add", { request }),
    followRemove: (p: any) => invoke("follow_remove", { key: p.key }),
    followPause: (p: any) => invoke("follow_pause", { key: p.key, choice: p.choice }),
    followResume: (p: any) => invoke("follow_resume", { key: p.key }),
    followDecide: (p: any) => invoke("follow_decide", { key: p.key, download: p.download }),
    followSet: (p: any) => invoke("follow_set", { key: p.key, patch: p.patch }),
    followInterval: (p: any) => invoke("follow_interval", { interval: p.interval }),
    followCheckNow: () => invoke("follow_check_now"),
    followViewed: (p: any) => invoke("follow_viewed", { key: p.key }),
    followRetry: (p: any) => invoke("follow_retry", { key: p.key, videoId: p.videoId }),
    followTrayHintShown: () => invoke("follow_tray_hint_shown"),
    followFollowedKey: (p: any) => invoke<string | null>("follow_followed_key", { url: p.url }),
    onFollowChanged: (listener: (data: unknown) => void) => subscribe("follow:changed", listener),

    // clipboard:*
    readClipboardText: () => invoke<string | null>("read_clipboard_text"),
    startClipboardWatch: (payload?: any) => invoke<boolean>("start_clipboard_watch", { payload }),
    stopClipboardWatch: () => invoke<boolean>("stop_clipboard_watch"),
    getBackgroundClipboardStatus: () => invoke<{ enabled: boolean }>("get_background_clipboard_status"),
    onClipboard: (listener: (data: unknown) => void) => subscribe("clipboard:url", listener),
    onClipboardStatus: (listener: (data: unknown) => void) => subscribe("clipboard:bgEnabled", listener),

    // window:action / window:focusMain
    windowAction: (action: any) => invoke<boolean>("window_action", { action: action?.action ?? action }),
    focusMainWindow: () => invoke<boolean>("focus_main_window"),
    openAppDataDir: () => invoke<boolean>("open_app_data_dir"),

    // whenDone:* — "When done: Sleep / Shut down" (src-tauri/src/commands/power_commands.rs)
    whenDoneStart: (payload: any) => invoke<boolean>("when_done_start", { action: payload?.action }),
    whenDoneCancel: () => invoke<boolean>("when_done_cancel"),
    whenDoneNow: () => invoke<boolean>("when_done_now"),
    onWhenDoneTick: (listener: (data: unknown) => void) => subscribe("whenDone:tick", listener),
    onWhenDoneResult: (listener: (data: unknown) => void) => subscribe("whenDone:result", listener),
    timerStart: (payload: any) => invoke<number | null>("timer_start", { action: payload?.action, minutes: payload?.minutes }),
    timerSetAction: (payload: any) => invoke<boolean>("timer_set_action", { action: payload?.action }),
    onWhenDoneExpired: (listener: (data: unknown) => void) => subscribe("whenDone:expired", listener),
  };
}
