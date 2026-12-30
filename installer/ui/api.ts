// Typed wrappers over the installer's Tauri commands and events.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Lang } from "./i18n";

export type ComponentKey = "ytdlp" | "ffmpeg" | "deno";
export type Part = "app" | ComponentKey;
export type StepState = "waiting" | "downloading" | "verifying" | "done" | "skipped" | "error";

export interface Context {
  mode: "install" | "update" | "uninstall";
  action: "fresh" | "upgrade" | "repair" | "downgrade";
  installed_version: string | null;
  version: string;
  default_dir: string;
  dir_locked: boolean;
  lang: Lang;
  running: { active_downloads: number } | null;
  missing_components: ComponentKey[];
  component_mb: Record<ComponentKey, number>;
  releases_url: string | null;
}

export interface InstallRequest {
  dir: string;
  desktop: boolean;
  start_menu: boolean;
  autostart: boolean;
  lang: Lang;
  components: ComponentKey[];
}

export interface UninstallRequest {
  remove_settings: boolean;
  remove_components: boolean;
}

export interface StepEvent {
  part: Part;
  state: StepState;
  received?: number;
  total?: number;
  error?: string;
}

export interface FinishedEvent {
  ok: boolean;
  components: { tool: ComponentKey; version: string | null; ok: boolean }[];
  error?: string;
}

/** Fixed install order of the components. */
export const COMPONENT_ORDER: ComponentKey[] = ["ytdlp", "ffmpeg", "deno"];

export const COMPONENT_LABEL: Record<ComponentKey, string> = {
  ytdlp: "yt-dlp",
  ffmpeg: "ffmpeg",
  deno: "Deno",
};

export const api = {
  getContext: () => invoke<Context>("get_context"),
  startInstall: (opts: InstallRequest) => invoke<void>("start_install", { opts }),
  startUpdate: () => invoke<void>("start_update"),
  cancel: () => invoke<void>("cancel"),
  startUninstall: (choice: UninstallRequest) => invoke<void>("start_uninstall", { choice }),
  launchApp: () => invoke<void>("launch_app"),
  openLog: () => invoke<void>("open_log"),
  closeWindow: () => invoke<void>("close_window"),
  pickDir: (current: string) => invoke<string | null>("pick_dir", { current }),
  onStep: (cb: (e: StepEvent) => void): Promise<UnlistenFn> => listen<StepEvent>("setup:step", (e) => cb(e.payload)),
  onFinished: (cb: (e: FinishedEvent) => void): Promise<UnlistenFn> =>
    listen<FinishedEvent>("setup:finished", (e) => cb(e.payload)),
};
