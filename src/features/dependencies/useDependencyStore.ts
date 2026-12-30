import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import { reportError } from "../../lib/errorHandler";
import type { DepsInstallOutcome, DepsProgress, DepsScanResult, ToolName } from "../../lib/ipc/types";
import { dismissalAfterNotNow, problemsOf, toolsToInstall } from "./dependencyModel";

/** Result code shown when the install call itself failed (no per-tool outcome came back). */
export const GENERIC_INSTALL_ERROR = "failed";

type DependencyState = {
  scan: DepsScanResult | null;
  /** Download size in bytes per tool key; best-effort, filled when the dialog opens. */
  sizes: Record<string, number>;
  /** Dismissed problem keys (`tool:kind`) from "Şimdi değil". */
  dismissed: string[];
  /** True once the stored dismissal list has been read, so the start-up prompt can trust `dismissed`. */
  dismissedLoaded: boolean;
  /** True once start-up has decided whether to open the dialog by itself. */
  startupDecided: boolean;
  dialogOpen: boolean;
  guideOpen: boolean;
  installing: boolean;
  progress: Partial<Record<ToolName, DepsProgress>>;
  /** Outcome of the last install: null = installed, string = error code. */
  results: Partial<Record<ToolName, string | null>>;
  /** Message of a rejected install call, shown in the dialog. */
  installError: string | null;

  /** Sets the stored dismissal list at start-up (no write). */
  loadDismissed: (dismissed: string[]) => void;
  rescan: (force?: boolean) => Promise<void>;
  openDialog: () => void;
  closeDialog: () => void;
  notNow: () => void;
  toggleGuide: () => void;
  install: () => Promise<DepsInstallOutcome[]>;
  cancel: () => void;
  resetDismissed: () => void;
};

export const useDependencyStore = create<DependencyState>((set, get) => ({
  scan: null,
  sizes: {},
  dismissed: [],
  dismissedLoaded: false,
  startupDecided: false,
  dialogOpen: false,
  guideOpen: false,
  installing: false,
  progress: {},
  results: {},
  installError: null,

  loadDismissed: dismissed => set({ dismissed, dismissedLoaded: true }),

  // Never while an install runs: the backend scan does not wait for it and would see half-moved files.
  rescan: async (force = false) => {
    if (get().installing) return;
    try {
      const scan = await ipc.scanDependencies({ forceUpdateCheck: force });
      set({ scan });
    } catch (err) {
      reportError(err, { source: "ipc", info: "scanDependencies" });
    }
  },

  openDialog: () => {
    const { installing, scan } = get();
    if (installing) {
      set({ dialogOpen: true });
      return;
    }
    set({ dialogOpen: true, guideOpen: false, progress: {}, results: {}, installError: null });
    const tools = scan ? toolsToInstall(scan) : [];
    if (tools.length === 0) return;
    ipc
      .getDependencySizes({ tools })
      .then(sizes => set(state => ({ sizes: { ...state.sizes, ...sizes } })))
      .catch(() => {
        /* sizes are optional: rows simply show no size */
      });
  },

  closeDialog: () => {
    if (get().installing) return;
    set({ dialogOpen: false });
  },

  notNow: () => {
    const { scan, dismissed, installing } = get();
    if (installing) return;
    if (scan) {
      const next = dismissalAfterNotNow(problemsOf(scan.tools), dismissed);
      set({ dismissed: next });
      ipc
        .setStoredPreferences({ dependencyDismissed: next })
        .catch(err => reportError(err, { source: "ipc", info: "setStoredPreferences" }));
    }
    set({ dialogOpen: false });
  },

  toggleGuide: () => set(state => ({ guideOpen: !state.guideOpen })),

  install: async () => {
    const { scan, installing } = get();
    if (!scan || installing) return [];
    const tools = toolsToInstall(scan);
    if (tools.length === 0) return [];

    set({ installing: true, progress: {}, results: {}, installError: null });
    const unsubscribe = ipc.onDependencyProgress(p =>
      set(state => ({ progress: { ...state.progress, [p.tool]: p } }))
    );
    let outcomes: DepsInstallOutcome[];
    let installError: string | null = null;
    try {
      outcomes = await ipc.installDependencies({ tools });
    } catch (err) {
      installError = err instanceof Error ? err.message : String(err);
      outcomes = tools.map(tool => ({ tool, ok: false, error: GENERIC_INSTALL_ERROR }));
    } finally {
      unsubscribe();
    }
    const results: Partial<Record<ToolName, string | null>> = {};
    for (const outcome of outcomes) {
      results[outcome.tool] = outcome.ok ? null : outcome.error ?? GENERIC_INSTALL_ERROR;
    }
    set({ installing: false, results, installError });
    await get().rescan();
    return outcomes;
  },

  cancel: () => {
    ipc.cancelDependencyInstall().catch(err => reportError(err, { source: "ipc", info: "cancelDependencyInstall" }));
  },

  resetDismissed: () => {
    set({ dismissed: [] });
    ipc
      .setStoredPreferences({ dependencyDismissed: null })
      .catch(err => reportError(err, { source: "ipc", info: "setStoredPreferences" }));
  }
}));
