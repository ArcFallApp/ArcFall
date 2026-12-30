import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import type {
  AddUrlRuleInput,
  AppSettings,
  AppSettingsPatch,
  CookieBrowser,
  DangerField,
  DangerPick,
  ImportPreview,
  Profile,
  ProfileFile,
  ProfilePatch,
  ProfileSettings,
  SecretField,
  SettingsView,
  UrlRulePatch
} from "../../lib/ipc/types";
import { translations, type Language } from "../../i18n/translations";
import { useDownloads } from "../../store/useDownloads";
import { useMenuStore } from "../../store/useMenu";
import type { SectionId } from "./settingsModel";
import { settingsErrorMessage } from "../../lib/settingsErrorMessage";

/**
 * Profiles and app settings as Rust stores them. Every value here is the one Rust returned:
 * nothing is changed before Rust accepts it (no optimistic updates), so a rejected write leaves
 * the old value on screen and tells the user why.
 */
export interface SettingsState {
  view: SettingsView | null;
  open: boolean;
  /** Profile shown in the settings window; null = the active profile. */
  editingProfileId: string | null;
  section: SectionId;
  query: string;
  importPreview: ImportPreview | null;
  error: string | null;
  /** Dangerous values waiting for Rust's confirmation window, as `${profileId}:${field}`. */
  dangerPending: string[];

  load(): Promise<void>;
  openSettings(opts?: { profileId?: string; section?: SectionId }): void;
  close(): void;
  updateProfile(id: string, patch: ProfilePatch): Promise<boolean>;
  /** Rust's "Retry with cookies" turned cookies on with `browser` in that profile: show it
   * without a reload (which would undo a Settings change still on its way, or clear its error). */
  noteCookiesOn(id: string, browser: Exclude<CookieBrowser, "none">): void;
  /** Writes one secret through Rust's own command (empty = clear); false when refused. */
  setSecret(id: string, field: SecretField, value: string): Promise<boolean>;
  /** Writes one dangerous value through Rust, which asks in its own window first (empty or off =
   * clear, no question). "cancelled": the user said Cancel there, nothing changed, no error. */
  setDanger(id: string, field: DangerField, value: string | boolean): Promise<"saved" | "cancelled" | "refused">;
  /** Hides the "saved secrets were lost" banner. */
  dismissSecretsLost(): Promise<boolean>;
  /** Opens the folder dialog, then stores the picked folder; false when cancelled or refused. */
  chooseOutputDir(id: string): Promise<boolean>;
  /** Rust opens the file dialog and stores the pick; false when cancelled or refused. */
  pickFile(id: string, which: ProfileFile): Promise<boolean>;
  clearFile(id: string, which: ProfileFile): Promise<boolean>;
  createProfile(name: string, copyFrom?: string): Promise<Profile | null>;
  renameProfile(id: string, name: string): Promise<boolean>;
  deleteProfile(id: string): Promise<boolean>;
  setActive(id: string): Promise<boolean>;
  updateApp(patch: AppSettingsPatch): Promise<boolean>;
  exportProfiles(ids: string[]): Promise<boolean>;
  pickImport(): Promise<boolean>;
  /** Imports the preview with the ticked dangerous values (Rust asks about them once); false when
   * refused or cancelled in Rust's window, and then the preview stays open. */
  confirmImport(picks?: DangerPick[]): Promise<boolean>;
  cancelImport(): void;
  // Smart Mode rules: false when Rust refused (the reason is in `error`).
  addRule(input: AddUrlRuleInput): Promise<boolean>;
  updateRule(id: string, patch: UrlRulePatch): Promise<boolean>;
  removeRule(id: string): Promise<boolean>;
  moveRule(id: string, up: boolean): Promise<boolean>;
  /** Music sites → the "Music" profile, named in the interface language. */
  addMusicPreset(): Promise<boolean>;
}

const translate = (key: string): string => {
  const lang = useMenuStore.getState().language as Language;
  return (translations[lang] ?? translations.english)[key] ?? translations.english[key] ?? key;
};

/**
 * Rust's message in the interface language when it is a known one, its own text otherwise, and
 * the generic "could not save" when there is none.
 */
const errorText = (err: unknown): string => {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : "";
  if (!raw.trim()) return translate("settings.errors.saveFailed");
  return settingsErrorMessage(raw, translate) ?? raw;
};

/** The menu bar shows the language and "clear finished" from the app settings. */
const syncMenu = (app: AppSettings) => {
  const language = app.language === "turkish" ? "turkish" : "english";
  useMenuStore.setState({ language, autoClearCompleted: app.autoClearCompleted });
};

// The view shows each profile's folder resolved (an unset one as the default folder); a write
// returns the stored value, where unset is null. Keep the shown folder unless the write set one.
/** Fast changes to one profile still waiting for Rust (see updateProfile). */
const bursts = new Map<
  string,
  {
    pending: number;
    seq: number;
    before: Profile;
    saved: { seq: number; profile: Profile } | null;
    /** A cookie retry noted while this burst was on its way (see noteCookiesOn): answers to
     * changes sent up to `seq` predate it; later changes were made on top of it. */
    cookiesOn?: { browser: Exclude<CookieBrowser, "none">; seq: number };
    /** The newest change in this burst that set the cookie switch or browser. */
    cookieSeq?: number;
    /** Dangerous values saved while this burst was on its way (see setDanger). The general update
     * never writes them, so an answer that arrives later, even to an older change, cannot hold
     * a newer one: they are laid over whatever the burst settles on. */
    danger?: Partial<ProfileSettings>;
  }
>();

const replaceProfile = (view: SettingsView, profile: Profile): SettingsView => ({
  ...view,
  profiles: view.profiles.map(p =>
    p.id === profile.id
      ? { ...profile, settings: { ...profile.settings, outputDir: profile.settings.outputDir ?? p.settings.outputDir } }
      : p
  )
});

/** Rust's ProfileSettings::settle_cookies: no browser keeps browser cookies off. */
const settleCookies = (s: ProfileSettings): ProfileSettings =>
  s.cookiesBrowser === "none" && s.cookiesFromBrowser ? { ...s, cookiesFromBrowser: false } : s;

export const useSettingsStore = create<SettingsState>((set, get) => {
  /** Runs one Rust call; on failure fills `error`, shows a notification and returns null. */
  const attempt = async <T>(call: () => Promise<T>): Promise<{ value: T } | null> => {
    try {
      const value = await call();
      set({ error: null });
      return { value };
    } catch (err) {
      const message = errorText(err);
      set({ error: message });
      useDownloads.getState().pushNotification({ message, type: "error" });
      return null;
    }
  };

  const withView = (change: (view: SettingsView) => SettingsView) => {
    const view = get().view;
    if (view) set({ view: change(view) });
  };

  let confirmingImport = false;

  // Delete, import and create answer with stored folders (an unset one is null); settings_get has
  // the folders the profiles really download to. Best effort: on failure the stored view stays.
  const refreshShownFolders = async () => {
    try {
      const view = await ipc.getSettings();
      if (view) set({ view });
    } catch {
      // keep the view the write returned
    }
  };

  return {
    view: null,
    open: false,
    editingProfileId: null,
    section: "general",
    query: "",
    importPreview: null,
    error: null,
    dangerPending: [],

    load: async () => {
      const result = await attempt(() => ipc.getSettings());
      if (!result) return;
      set({ view: result.value });
      syncMenu(result.value.app);
    },

    openSettings: opts =>
      set(state => ({
        open: true,
        editingProfileId: opts?.profileId ?? null,
        section: opts?.section ?? state.section,
        error: null
      })),

    close: () => set({ open: false, editingProfileId: null, query: "", importPreview: null, error: null }),

    updateProfile: async (id, patch) => {
      const shown = get().view?.profiles.find(p => p.id === id);
      if (!shown) {
        const result = await attempt(() => ipc.updateProfile({ id, patch }));
        if (result) withView(view => replaceProfile(view, result.value));
        return result !== null;
      }
      // The change is shown at once: a chip or switch clicked again before Rust answers builds on
      // it instead of on the old value (which would drop the first click or resend it).
      let burst = bursts.get(id);
      if (!burst) {
        burst = { pending: 0, seq: 0, before: shown, saved: null };
        bursts.set(id, burst);
      }
      const seq = ++burst.seq;
      burst.pending++;
      if ("cookiesFromBrowser" in patch || "cookiesBrowser" in patch) burst.cookieSeq = seq;
      // Shown as Rust will store it (a browser set to none also turns cookies off).
      const next = settleCookies({ ...shown.settings, ...patch } as ProfileSettings);
      withView(view => replaceProfile(view, { ...shown, settings: next }));
      const result = await attempt(() => ipc.updateProfile({ id, patch }));
      if (result && (!burst.saved || seq > burst.saved.seq)) {
        const answer = result.value;
        const retry = burst.cookiesOn && seq <= burst.cookiesOn.seq ? burst.cookiesOn.browser : null;
        burst.saved = {
          seq,
          profile: retry
            ? { ...answer, settings: { ...answer.settings, cookiesBrowser: retry, cookiesFromBrowser: true } }
            : answer
        };
      }
      burst.pending--;
      // Rust applies the changes in order, so the newest answer it saved holds all the saved ones;
      // until the last change is answered the shown values stay ahead of it.
      if (burst.pending === 0) {
        bursts.delete(id);
        const base = burst.saved?.profile ?? burst.before;
        const settled = burst.danger ? { ...base, settings: { ...base.settings, ...burst.danger } } : base;
        withView(view => replaceProfile(view, settled));
        // A cookie change sent before a noted retry may have reached Rust before or after the
        // retry's own write: only Rust knows which won, so ask it once.
        if (burst.cookiesOn && burst.cookieSeq !== undefined && burst.cookieSeq <= burst.cookiesOn.seq) void get().load();
      }
      return result !== null;
    },

    noteCookiesOn: (id, browser) => {
      const on = (p: Profile): Profile => ({ ...p, settings: { ...p.settings, cookiesBrowser: browser, cookiesFromBrowser: true } });
      // A Settings change still on its way settles on `before` or Rust's answer: both get it too.
      const burst = bursts.get(id);
      if (burst) {
        burst.before = on(burst.before);
        if (burst.saved) burst.saved.profile = on(burst.saved.profile);
        burst.cookiesOn = { browser, seq: burst.seq };
      }
      const shown = get().view?.profiles.find(p => p.id === id);
      if (shown) withView(view => replaceProfile(view, on(shown)));
    },

    chooseOutputDir: async id => {
      const picked = await attempt(() => ipc.selectOutput());
      if (!picked || !picked.value) return false;
      const path = picked.value;
      const result = await attempt(() => ipc.setProfileOutputDir({ id, path }));
      if (!result) return false;
      withView(view => replaceProfile(view, result.value));
      return true;
    },

    pickFile: async (id, which) => {
      const result = await attempt(() => ipc.pickProfileFile({ id, which }));
      if (!result || !result.value) return false;
      const picked = result.value;
      withView(view => replaceProfile(view, picked));
      return true;
    },

    clearFile: async (id, which) => {
      const result = await attempt(() => ipc.clearProfileFile({ id, which }));
      if (!result) return false;
      withView(view => replaceProfile(view, result.value));
      return true;
    },

    // Rust answers with the whole view: the secret states are its, the profiles are unchanged.
    setSecret: async (id, field, value) => {
      const result = await attempt(() => ipc.setProfileSecret({ id, field, value }));
      if (!result) return false;
      withView(view => ({ ...view, secrets: result.value.secrets, secretsLost: result.value.secretsLost }));
      return true;
    },

    setDanger: async (id, field, value) => {
      const key = `${id}:${field}`;
      set(state => ({ dangerPending: [...state.dangerPending, key] }));
      try {
        const result = await attempt(() => ipc.setProfileDanger({ id, field, value }));
        if (!result) return "refused";
        if (result.value.outcome === "cancelled") return "cancelled";
        const saved = result.value.view.profiles.find(p => p.id === id)?.settings[field];
        if (saved === undefined) return "saved";
        // Only this value is taken: the rest of the shown profile may hold changes still on their
        // way (updateProfile); the burst lays it over whatever it settles on.
        const withIt = (p: Profile): Profile => ({ ...p, settings: { ...p.settings, [field]: saved } });
        const burst = bursts.get(id);
        if (burst) burst.danger = { ...burst.danger, [field]: saved };
        const shown = get().view?.profiles.find(p => p.id === id);
        if (shown) withView(view => replaceProfile(view, withIt(shown)));
        return "saved";
      } finally {
        set(state => ({ dangerPending: state.dangerPending.filter(k => k !== key) }));
      }
    },

    dismissSecretsLost: async () => {
      const result = await attempt(() => ipc.dismissSecretsLost());
      if (!result) return false;
      withView(view => ({ ...view, secrets: result.value.secrets, secretsLost: result.value.secretsLost }));
      return true;
    },

    createProfile: async (name, copyFrom) => {
      const result = await attempt(() => ipc.createProfile(copyFrom ? { name, copyFrom } : { name }));
      if (!result) return null;
      withView(view => ({ ...view, profiles: [...view.profiles, result.value] }));
      await refreshShownFolders();
      return result.value;
    },

    renameProfile: async (id, name) => {
      const result = await attempt(() => ipc.renameProfile({ id, name }));
      if (!result) return false;
      withView(view => replaceProfile(view, result.value));
      return true;
    },

    deleteProfile: async id => {
      const result = await attempt(() => ipc.deleteProfile({ id }));
      if (!result) return false;
      set(state => ({
        view: result.value,
        editingProfileId: state.editingProfileId === id ? null : state.editingProfileId
      }));
      await refreshShownFolders();
      return true;
    },

    setActive: async id => {
      const result = await attempt(() => ipc.setActiveProfile({ id }));
      if (!result) return false;
      withView(view => ({ ...view, activeProfileId: id }));
      return true;
    },

    updateApp: async patch => {
      const result = await attempt(() => ipc.updateAppSettings(patch));
      if (!result) return false;
      withView(view => ({ ...view, app: result.value }));
      syncMenu(result.value);
      return true;
    },

    exportProfiles: async ids => {
      const result = await attempt(() => ipc.exportProfiles({ ids }));
      return Boolean(result?.value);
    },

    pickImport: async () => {
      const result = await attempt(() => ipc.importProfilesPick());
      if (!result || !result.value) return false;
      set({ importPreview: result.value });
      return true;
    },

    confirmImport: async (picks = []) => {
      const preview = get().importPreview;
      // A second click while the first runs would find the token already used.
      if (!preview || confirmingImport) return false;
      confirmingImport = true;
      try {
        const result = await attempt(() => ipc.importProfilesConfirm({ token: preview.token, picks }));
        // Cancel in Rust's window: nothing was imported and the import still waits.
        if (!result || result.value.outcome === "cancelled") return false;
        set({ view: result.value.view, importPreview: null });
        await refreshShownFolders();
        return true;
      } finally {
        confirmingImport = false;
      }
    },

    cancelImport: () => set({ importPreview: null }),

    addRule: async input => {
      const result = await attempt(() => ipc.addUrlRule(input));
      if (!result) return false;
      withView(view => ({ ...view, urlRules: [...view.urlRules, result.value] }));
      return true;
    },

    updateRule: async (id, patch) => {
      const result = await attempt(() => ipc.updateUrlRule({ id, patch }));
      if (!result) return false;
      withView(view => ({ ...view, urlRules: view.urlRules.map(r => (r.id === id ? result.value : r)) }));
      return true;
    },

    // Remove and move change only the rules: the answer's profiles carry stored folders (unset =
    // null), so the shown profiles stay and only the rule list is taken.
    removeRule: async id => {
      const result = await attempt(() => ipc.removeUrlRule({ id }));
      if (!result) return false;
      withView(view => ({ ...view, urlRules: result.value.urlRules }));
      return true;
    },

    moveRule: async (id, up) => {
      const result = await attempt(() => ipc.moveUrlRule({ id, up }));
      if (!result) return false;
      withView(view => ({ ...view, urlRules: result.value.urlRules }));
      return true;
    },

    // May make a profile, so the whole view is taken and its folders resolved like after create.
    addMusicPreset: async () => {
      const result = await attempt(() => ipc.addMusicPreset({ profileName: translate("smart.preset.profileName") }));
      if (!result) return false;
      set({ view: result.value });
      await refreshShownFolders();
      return true;
    }
  };
});

export const selectActiveProfile = (s: Pick<SettingsState, "view">): Profile | null =>
  s.view?.profiles.find(p => p.id === s.view?.activeProfileId) ?? null;

export const selectEditingProfile = (s: Pick<SettingsState, "view" | "editingProfileId">): Profile | null => {
  const id = s.editingProfileId ?? s.view?.activeProfileId;
  return s.view?.profiles.find(p => p.id === id) ?? null;
};

export const selectApp = (s: Pick<SettingsState, "view">): AppSettings | null => s.view?.app ?? null;
