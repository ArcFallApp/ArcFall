import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import { reportError } from "../../lib/errorHandler";
import { loadReleaseNotes } from "./releaseNotes";
import { compareVersions, isPlainVersion, notesUpTo, startupDecision, type ReleaseNotes } from "./whatsNewModel";

type WhatsNewState = {
  /** Every bundled release note, loaded once. */
  notes: ReleaseNotes[];
  /** Last version whose notes were shown (stored preference); null = first run. */
  seen: string | null;
  /** True once the stored preferences were read successfully. */
  seenLoaded: boolean;
  startupDone: boolean;
  open: boolean;
  /** Notes in the window, newest first. */
  shown: ReleaseNotes[];
  appVersion: string | null;
  /** Whether the open window came from the startup check (closing it then marks the version seen). */
  fromStartup: boolean;
  loadSeen: (seen: string | null) => void;
  runStartup: (current: string) => void;
  openAll: () => void;
  close: () => void;
  hasUnseen: () => boolean;
};

export const useWhatsNewStore = create<WhatsNewState>((set, get) => {
  const markSeen = (version: string) => {
    set({ seen: version });
    ipc
      .setStoredPreferences({ whatsNewSeen: version })
      .catch(err => reportError(err, { source: "ipc", info: "setStoredPreferences" }));
  };

  return {
    notes: loadReleaseNotes(),
    seen: null,
    seenLoaded: false,
    startupDone: false,
    open: false,
    shown: [],
    appVersion: null,
    fromStartup: false,

    loadSeen: seen => set({ seen, seenLoaded: true }),

    runStartup: current => {
      set({ appVersion: current });
      const { seenLoaded, startupDone, seen, notes } = get();
      if (!seenLoaded || startupDone || !isPlainVersion(current)) return;
      set({ startupDone: true });
      const decision = startupDecision(seen, current, notes);
      if (decision.show.length > 0) {
        set({ open: true, shown: decision.show, fromStartup: true });
      } else if (decision.markSeen) {
        markSeen(current);
      }
    },

    openAll: () => {
      const { appVersion, notes } = get();
      const shown = appVersion && isPlainVersion(appVersion) ? notesUpTo(appVersion, notes) : notesUpTo("999999.0.0", notes);
      set({ open: true, shown, fromStartup: false });
    },

    close: () => {
      const { fromStartup, appVersion } = get();
      set({ open: false, fromStartup: false });
      if (fromStartup && appVersion) markSeen(appVersion);
    },

    hasUnseen: () => {
      const { appVersion, seen, notes } = get();
      if (!appVersion || !isPlainVersion(appVersion) || seen === null) return false;
      if (!notes.some(n => n.version === appVersion)) return false;
      return compareVersions(seen, appVersion) < 0;
    }
  };
});
