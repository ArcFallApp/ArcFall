import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import type { AppUpdateInfo, AppUpdateProgress } from "../../lib/ipc/types";
import type { ReleaseNotes } from "../whatsNew/whatsNewModel";
import { toNotes, type ProgressSample } from "./appUpdateModel";

type Notify = (message: string, type?: "success" | "error" | "warning") => void;
type Translate = (key: string) => string;

export type AppUpdatePhase = "idle" | "ready" | "installing" | "failed";

type AppUpdateState = {
  phase: AppUpdatePhase;
  info: AppUpdateInfo | null;
  notes: ReleaseNotes | null;
  progress: AppUpdateProgress | null;
  /** Download progress over time, for the time-left estimate. */
  samples: ProgressSample[];
  /** The install's error code ("network", "badChecksum", …) while `phase` is "failed". */
  error: string | null;
  startupDone: boolean;
  runStartup: () => Promise<void>;
  checkNow: (notify: Notify, t: Translate) => Promise<void>;
  later: () => void;
  install: () => Promise<void>;
  cancel: () => Promise<void>;
};

const codeOf = (err: unknown): string =>
  typeof err === "string" ? err : err instanceof Error ? err.message : "unknown";

export const useAppUpdateStore = create<AppUpdateState>((set, get) => {
  const offer = (info: AppUpdateInfo) =>
    set({ phase: "ready", info, notes: toNotes(info.notes, info.version), progress: null, samples: [], error: null });

  return {
    phase: "idle",
    info: null,
    notes: null,
    progress: null,
    samples: [],
    error: null,
    startupDone: false,

    runStartup: async () => {
      if (get().startupDone) return;
      set({ startupDone: true });
      try {
        const info = await ipc.appUpdateCheck({});
        if (info && get().phase === "idle") offer(info);
      } catch {
        // Offline or rate-limited: the next start tries again.
      }
    },

    checkNow: async (notify, t) => {
      if (get().phase === "installing") return;
      try {
        const info = await ipc.appUpdateCheck({ force: true });
        if (info) offer(info);
        else notify(t("appUpdate.upToDate"), "success");
      } catch {
        notify(t("appUpdate.checkFailed"), "error");
      }
    },

    later: () => {
      if (get().phase !== "installing") set({ phase: "idle" });
    },

    install: async () => {
      if (get().phase === "installing") return;
      set({ phase: "installing", progress: null, samples: [], error: null });
      const unsubscribe = ipc.onAppUpdateProgress(progress => {
        if (progress.stage === "downloading") {
          set(s => ({ progress, samples: [...s.samples.slice(-50), { t: Date.now(), received: progress.received }] }));
        } else {
          set({ progress });
        }
      });
      try {
        await ipc.appUpdateInstall();
      } catch (err) {
        const code = codeOf(err);
        if (code === "cancelled") set({ phase: "ready", progress: null, samples: [] });
        else set({ phase: "failed", error: code, progress: null, samples: [] });
      } finally {
        unsubscribe();
      }
    },

    cancel: async () => {
      await ipc.appUpdateCancel().catch(() => false);
    }
  };
});
