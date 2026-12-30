import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile, ProfileSettings, SettingsView, AppSettings, UrlRule } from "../../lib/ipc/types";
import { advancedProfileDefaults } from "../../lib/ipc/types";

const ipcMock = {
  getSettings: vi.fn(),
  updateProfile: vi.fn(),
  setProfileOutputDir: vi.fn(),
  pickProfileFile: vi.fn(),
  clearProfileFile: vi.fn(),
  selectOutput: vi.fn(),
  createProfile: vi.fn(),
  renameProfile: vi.fn(),
  deleteProfile: vi.fn(),
  setActiveProfile: vi.fn(),
  updateAppSettings: vi.fn(),
  exportProfiles: vi.fn(),
  importProfilesPick: vi.fn(),
  importProfilesConfirm: vi.fn(),
  setProfileDanger: vi.fn(),
  addUrlRule: vi.fn(),
  updateUrlRule: vi.fn(),
  removeUrlRule: vi.fn(),
  moveUrlRule: vi.fn(),
  addMusicPreset: vi.fn()
};
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useSettingsStore, selectActiveProfile, selectEditingProfile, selectApp } = await import("./useSettingsStore");
const { useDownloads } = await import("../../store/useDownloads");
const { useMenuStore } = await import("../../store/useMenu");
const initial = useSettingsStore.getState();

const settings = (over: Partial<ProfileSettings> = {}): ProfileSettings => ({
  outputDir: null,
  fileName: [{ kind: "field", field: "title" }],
  audioOnly: false,
  quality: "1080p",
  audioFormat: "mp3",
  writeSubs: false,
  subLangs: "en",
  embedSubs: false,
  embedThumbnail: false,
  embedMetadata: true,
  ...advancedProfileDefaults,
  ...over
});
const app: AppSettings = {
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
const profile = (id: string, name: string, over: Partial<ProfileSettings> = {}): Profile => ({
  id,
  name,
  settings: settings(over)
});
const view = (profiles: Profile[], activeProfileId = "default", urlRules: UrlRule[] = []): SettingsView => ({
  version: 1,
  activeProfileId,
  profiles,
  app,
  urlRules,
  defaults: { profile: settings(), app },
  secrets: {},
  secretsLost: false
});
const twoProfiles = () => view([profile("default", "Default"), profile("p2", "Music", { audioOnly: true })]);

const loadWith = async (v: SettingsView) => {
  ipcMock.getSettings.mockResolvedValue(v);
  await useSettingsStore.getState().load();
};

describe("useSettingsStore", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useSettingsStore.setState(initial, true);
    useDownloads.setState({ notifications: [], notificationQueue: [] });
  });

  it("after load the active profile is Default", async () => {
    await loadWith(twoProfiles());
    expect(selectActiveProfile(useSettingsStore.getState())?.id).toBe("default");
    expect(selectApp(useSettingsStore.getState())).toEqual(app);
  });

  it("updateProfile keeps the value Rust returned", async () => {
    await loadWith(twoProfiles());
    // Rust normalizes the patch: the stored value is what it returns, not what was sent.
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default", { quality: "720p" }));
    const ok = await useSettingsStore.getState().updateProfile("default", { quality: "720" });
    expect(ok).toBe(true);
    expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { quality: "720" } });
    expect(selectActiveProfile(useSettingsStore.getState())?.settings.quality).toBe("720p");
    expect(useSettingsStore.getState().error).toBeNull();
  });

  it("a rejected updateProfile keeps the old value, fills error and shows a notification", async () => {
    await loadWith(twoProfiles());
    ipcMock.updateProfile.mockRejectedValue(new Error("subtitle languages are not valid"));
    const ok = await useSettingsStore.getState().updateProfile("default", { subLangs: "!!" });
    expect(ok).toBe(false);
    expect(selectActiveProfile(useSettingsStore.getState())?.settings.subLangs).toBe("en");
    expect(useSettingsStore.getState().error).toBe("subtitle languages are not valid");
    const shown = [...useDownloads.getState().notifications, ...useDownloads.getState().notificationQueue];
    expect(shown.map(n => n.message)).toContain("subtitle languages are not valid");
  });

  it("a second fast change builds on the first one before Rust has answered", async () => {
    await loadWith(twoProfiles());
    let answerFirst!: (p: Profile) => void;
    ipcMock.updateProfile
      .mockImplementationOnce(() => new Promise<Profile>(resolve => (answerFirst = resolve)))
      .mockImplementationOnce(async ({ patch }: { patch: Partial<ProfileSettings> }) => profile("default", "Default", patch));
    const store = useSettingsStore.getState();
    const first = store.updateProfile("default", { fileName: [{ kind: "field" as const, field: "title" }, { kind: "field" as const, field: "uploader" }] });
    // A chip reads the shown value to build the next list: it must already hold the first click.
    const shown = selectActiveProfile(useSettingsStore.getState())!.settings.fileName;
    expect(shown).toEqual([{ kind: "field" as const, field: "title" }, { kind: "field" as const, field: "uploader" }]);
    const second = store.updateProfile("default", { fileName: [...shown, { kind: "field" as const, field: "upload_date" }] });
    // The first answer arrives while the second is still on its way: the newer value stays shown.
    answerFirst(profile("default", "Default", { fileName: [{ kind: "field" as const, field: "title" }, { kind: "field" as const, field: "uploader" }] }));
    await first;
    expect(selectActiveProfile(useSettingsStore.getState())!.settings.fileName).toEqual([{ kind: "field" as const, field: "title" }, { kind: "field" as const, field: "uploader" }, { kind: "field" as const, field: "upload_date" }]);
    expect(await second).toBe(true);
    expect(selectActiveProfile(useSettingsStore.getState())!.settings.fileName).toEqual([{ kind: "field" as const, field: "title" }, { kind: "field" as const, field: "uploader" }, { kind: "field" as const, field: "upload_date" }]);
  });

  it("choosing no browser shows the cookie switch off at once, as Rust will store it", async () => {
    await loadWith(view([profile("default", "Default", { cookiesBrowser: "firefox", cookiesFromBrowser: true })]));
    let answer!: (p: Profile) => void;
    ipcMock.updateProfile.mockImplementationOnce(() => new Promise<Profile>(resolve => (answer = resolve)));
    const pending = useSettingsStore.getState().updateProfile("default", { cookiesBrowser: "none" });
    const shown = selectActiveProfile(useSettingsStore.getState())!.settings;
    expect(shown.cookiesBrowser).toBe("none");
    expect(shown.cookiesFromBrowser).toBe(false);
    // Only the change asked for is sent; Rust settles the switch itself.
    expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { cookiesBrowser: "none" } });
    answer(profile("default", "Default", { cookiesBrowser: "none", cookiesFromBrowser: false }));
    await pending;
  });

  it("a cookie retry's change is shown without reloading: the on-screen error stays", async () => {
    await loadWith(twoProfiles());
    useSettingsStore.setState({ error: "subtitle languages are not valid" });
    useSettingsStore.getState().noteCookiesOn("p2", "brave");
    const p2 = useSettingsStore.getState().view!.profiles.find(p => p.id === "p2")!.settings;
    expect([p2.cookiesBrowser, p2.cookiesFromBrowser, p2.audioOnly]).toEqual(["brave", true, true]);
    expect(useSettingsStore.getState().error).toBe("subtitle languages are not valid");
    expect(ipcMock.getSettings).toHaveBeenCalledTimes(1);
  });

  it("a cookie retry during a Settings change keeps both once that change settles", async () => {
    await loadWith(twoProfiles());
    let answer!: (p: Profile) => void;
    ipcMock.updateProfile.mockImplementationOnce(() => new Promise<Profile>(resolve => (answer = resolve)));
    const pending = useSettingsStore.getState().updateProfile("default", { quality: "720p" });
    useSettingsStore.getState().noteCookiesOn("default", "firefox");
    let shown = selectActiveProfile(useSettingsStore.getState())!.settings;
    expect([shown.quality, shown.cookiesFromBrowser]).toEqual(["720p", true]);
    // Rust answered the quality change before it saw the retry.
    answer(profile("default", "Default", { quality: "720p" }));
    await pending;
    shown = selectActiveProfile(useSettingsStore.getState())!.settings;
    expect([shown.quality, shown.cookiesBrowser, shown.cookiesFromBrowser]).toEqual(["720p", "firefox", true]);
  });

  it("cookies turned off after a noted retry stay off", async () => {
    await loadWith(twoProfiles());
    let answerFirst!: (p: Profile) => void;
    ipcMock.updateProfile
      .mockImplementationOnce(() => new Promise<Profile>(resolve => (answerFirst = resolve)))
      .mockImplementationOnce(async () => profile("default", "Default", { quality: "720p", cookiesBrowser: "firefox", cookiesFromBrowser: false }));
    const store = useSettingsStore.getState();
    const first = store.updateProfile("default", { quality: "720p" });
    store.noteCookiesOn("default", "firefox");
    const second = store.updateProfile("default", { cookiesFromBrowser: false });
    answerFirst(profile("default", "Default", { quality: "720p" }));
    await Promise.all([first, second]);
    expect(selectActiveProfile(useSettingsStore.getState())!.settings.cookiesFromBrowser).toBe(false);
  });

  it("a cookie switch change already on its way when a retry is noted is settled by asking Rust", async () => {
    // 🍪 was clicked off, then the retry turned cookies on: which of the two Rust saved last is
    // unknown, so the store reads Rust's answer once instead of guessing.
    await loadWith(twoProfiles());
    let answer!: (p: Profile) => void;
    ipcMock.updateProfile.mockImplementationOnce(() => new Promise<Profile>(resolve => (answer = resolve)));
    const pending = useSettingsStore.getState().updateProfile("default", { cookiesFromBrowser: false });
    useSettingsStore.getState().noteCookiesOn("default", "firefox");
    const loadsBefore = ipcMock.getSettings.mock.calls.length;
    answer(profile("default", "Default", { cookiesBrowser: "firefox", cookiesFromBrowser: false }));
    await pending;
    expect(ipcMock.getSettings.mock.calls.length).toBe(loadsBefore + 1);
  });

  it("a retry noted during a change that does not touch cookies needs no reload", async () => {
    await loadWith(twoProfiles());
    let answer!: (p: Profile) => void;
    ipcMock.updateProfile.mockImplementationOnce(() => new Promise<Profile>(resolve => (answer = resolve)));
    const pending = useSettingsStore.getState().updateProfile("default", { quality: "720p" });
    useSettingsStore.getState().noteCookiesOn("default", "firefox");
    const loadsBefore = ipcMock.getSettings.mock.calls.length;
    answer(profile("default", "Default", { quality: "720p" }));
    await pending;
    expect(ipcMock.getSettings.mock.calls.length).toBe(loadsBefore);
  });

  it("a fast double toggle sends on, then off", async () => {
    await loadWith(twoProfiles());
    ipcMock.updateProfile.mockImplementation(async ({ patch }: { patch: Partial<ProfileSettings> }) => profile("default", "Default", patch));
    const store = useSettingsStore.getState();
    const toggle = () => {
      const on = selectActiveProfile(useSettingsStore.getState())!.settings.embedSubs;
      return store.updateProfile("default", { embedSubs: !on });
    };
    await Promise.all([toggle(), toggle()]);
    expect(ipcMock.updateProfile.mock.calls.map(c => c[0].patch.embedSubs)).toEqual([true, false]);
    expect(selectActiveProfile(useSettingsStore.getState())!.settings.embedSubs).toBe(false);
  });

  it("when the last of several fast changes fails, the newest saved value is shown", async () => {
    await loadWith(twoProfiles());
    ipcMock.updateProfile
      .mockImplementationOnce(async () => profile("default", "Default", { quality: "720p" }))
      .mockImplementationOnce(async () => Promise.reject("The speed limit must be a number with K, M or G, for example 2M."));
    const store = useSettingsStore.getState();
    await Promise.all([store.updateProfile("default", { quality: "720p" }), store.updateProfile("default", { rateLimit: "x" })]);
    const s = selectActiveProfile(useSettingsStore.getState())!.settings;
    expect(s.quality).toBe("720p");
    expect(s.rateLimit).toBe(settings().rateLimit);
  });

  it("a known Rust refusal is shown in the interface language", async () => {
    await loadWith(twoProfiles());
    useMenuStore.setState({ language: "turkish" });
    ipcMock.renameProfile.mockRejectedValue("The profile name contains control or invisible characters.");
    expect(await useSettingsStore.getState().renameProfile("p2", "x")).toBe(false);
    expect(useSettingsStore.getState().error).toBe("Profil adında denetim karakteri ya da görünmez karakter var.");
    useMenuStore.setState({ language: "english" });
  });

  it("pickFile stores the file Rust picked; cancel changes nothing", async () => {
    await loadWith(twoProfiles());
    ipcMock.pickProfileFile.mockResolvedValueOnce(profile("default", "Default", { cookieFile: "C:\\c.txt" }));
    expect(await useSettingsStore.getState().pickFile("default", "cookieFile")).toBe(true);
    expect(ipcMock.pickProfileFile).toHaveBeenCalledWith({ id: "default", which: "cookieFile" });
    expect(selectEditingProfile(useSettingsStore.getState())?.settings.cookieFile).toBe("C:\\c.txt");
    ipcMock.pickProfileFile.mockResolvedValueOnce(null);
    expect(await useSettingsStore.getState().pickFile("default", "cookieFile")).toBe(false);
    expect(selectEditingProfile(useSettingsStore.getState())?.settings.cookieFile).toBe("C:\\c.txt");
  });

  it("clearFile takes the profile Rust returned", async () => {
    await loadWith(view([profile("default", "Default", { archiveFile: "C:\\a.txt" })]));
    ipcMock.clearProfileFile.mockResolvedValueOnce(profile("default", "Default"));
    expect(await useSettingsStore.getState().clearFile("default", "archiveFile")).toBe(true);
    expect(ipcMock.clearProfileFile).toHaveBeenCalledWith({ id: "default", which: "archiveFile" });
    expect(selectEditingProfile(useSettingsStore.getState())?.settings.archiveFile).toBeNull();
  });

  it("openSettings({profileId}) edits that profile and leaves the active one alone", async () => {
    await loadWith(twoProfiles());
    useSettingsStore.getState().openSettings({ profileId: "p2" });
    const s = useSettingsStore.getState();
    expect(s.open).toBe(true);
    expect(s.editingProfileId).toBe("p2");
    expect(selectEditingProfile(s)?.name).toBe("Music");
    expect(selectActiveProfile(s)?.id).toBe("default");
    expect(ipcMock.setActiveProfile).not.toHaveBeenCalled();
  });

  it("without a profileId the settings edit the active profile", async () => {
    await loadWith(twoProfiles());
    useSettingsStore.getState().openSettings();
    expect(selectEditingProfile(useSettingsStore.getState())?.id).toBe("default");
  });

  it("deleteProfile takes the view Rust returned", async () => {
    await loadWith(view([profile("default", "Default"), profile("p2", "Music")], "p2"));
    const after = view([profile("default", "Default")], "default");
    ipcMock.deleteProfile.mockResolvedValue(after);
    ipcMock.getSettings.mockResolvedValue(after);
    await useSettingsStore.getState().deleteProfile("p2");
    expect(ipcMock.deleteProfile).toHaveBeenCalledWith({ id: "p2" });
    expect(useSettingsStore.getState().view).toEqual(after);
    expect(selectActiveProfile(useSettingsStore.getState())?.id).toBe("default");
  });

  it("confirmImport clears the preview and takes the new profiles", async () => {
    await loadWith(twoProfiles());
    ipcMock.importProfilesPick.mockResolvedValue({
      token: "tok",
      profiles: [{ name: "Podcasts", finalName: "Podcasts", droppedFields: 0, danger: [] }]
    });
    await useSettingsStore.getState().pickImport();
    expect(useSettingsStore.getState().importPreview?.token).toBe("tok");
    const after = view([...twoProfiles().profiles, profile("p3", "Podcasts")]);
    ipcMock.importProfilesConfirm.mockResolvedValue({ outcome: "saved", view: after });
    ipcMock.getSettings.mockResolvedValue(after);
    await useSettingsStore.getState().confirmImport();
    expect(ipcMock.importProfilesConfirm).toHaveBeenCalledWith({ token: "tok", picks: [] });
    expect(useSettingsStore.getState().importPreview).toBeNull();
    expect(useSettingsStore.getState().view?.profiles.map(p => p.name)).toEqual(["Default", "Music", "Podcasts"]);
  });

  it("a second Import click while the first is running sends nothing and shows no error", async () => {
    await loadWith(twoProfiles());
    useSettingsStore.setState({ importPreview: { token: "tok", profiles: [] } as any });
    const after = view([...twoProfiles().profiles, profile("p3", "Podcasts")]);
    ipcMock.importProfilesConfirm.mockImplementation(async () => ({ outcome: "saved", view: after }));
    ipcMock.getSettings.mockResolvedValue(after);
    const [first, second] = await Promise.all([
      useSettingsStore.getState().confirmImport(),
      useSettingsStore.getState().confirmImport()
    ]);
    expect([first, second]).toEqual([true, false]);
    expect(ipcMock.importProfilesConfirm).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().error).toBeNull();
  });

  it("confirmImport sends the ticked dangerous values; Cancel in Rust's window keeps the preview without an error", async () => {
    await loadWith(twoProfiles());
    useSettingsStore.setState({ importPreview: { token: "tok", profiles: [] } as any });
    ipcMock.importProfilesConfirm.mockResolvedValue({ outcome: "cancelled" });
    const picks = [{ profile: 0, field: "execAfter" as const }];
    expect(await useSettingsStore.getState().confirmImport(picks)).toBe(false);
    expect(ipcMock.importProfilesConfirm).toHaveBeenCalledWith({ token: "tok", picks });
    expect(useSettingsStore.getState().importPreview?.token).toBe("tok");
    expect(useSettingsStore.getState().error).toBeNull();
  });

  it("setDanger takes the profile from Rust's answer and says when Rust's window was cancelled", async () => {
    await loadWith(twoProfiles());
    const after = twoProfiles();
    after.profiles[0] = { ...after.profiles[0], settings: { ...after.profiles[0].settings, rawArgs: "--write-comments" } };
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "saved", view: after });
    expect(await useSettingsStore.getState().setDanger("default", "rawArgs", "--write-comments")).toBe("saved");
    expect(ipcMock.setProfileDanger).toHaveBeenCalledWith({ id: "default", field: "rawArgs", value: "--write-comments" });
    expect(useSettingsStore.getState().view?.profiles[0].settings.rawArgs).toBe("--write-comments");
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "cancelled" });
    expect(await useSettingsStore.getState().setDanger("default", "rawArgs", "--x")).toBe("cancelled");
    expect(useSettingsStore.getState().view?.profiles[0].settings.rawArgs).toBe("--write-comments");
    ipcMock.setProfileDanger.mockRejectedValue("Another confirmation is already open.");
    expect(await useSettingsStore.getState().setDanger("default", "rawArgs", "--x")).toBe("refused");
    expect(useSettingsStore.getState().error).not.toBeNull();
    expect(useSettingsStore.getState().dangerPending).toEqual([]);
  });

  it("a dangerous value saved while a Settings change is on its way survives that change's older answer", async () => {
    await loadWith(twoProfiles());
    let answer!: (p: Profile) => void;
    ipcMock.updateProfile.mockImplementationOnce(() => new Promise<Profile>(resolve => (answer = resolve)));
    const pending = useSettingsStore.getState().updateProfile("default", { quality: "720p" });
    const after = twoProfiles();
    after.profiles[0] = { ...after.profiles[0], settings: { ...after.profiles[0].settings, rawArgs: "--write-comments" } };
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "saved", view: after });
    expect(await useSettingsStore.getState().setDanger("default", "rawArgs", "--write-comments")).toBe("saved");
    // Rust saved the quality change before the dangerous one: its answer still has the old value.
    answer(profile("default", "Default", { quality: "720p" }));
    await pending;
    const shown = selectActiveProfile(useSettingsStore.getState())!.settings;
    expect([shown.quality, shown.rawArgs]).toEqual(["720p", "--write-comments"]);
  });

  it("after delete, import and create the folder rows show the resolved folders, not the stored null", async () => {
    // Rust's write responses carry stored values (an unset folder is null); settings_get carries
    // the folder the profile really downloads to.
    const shown = (profiles: Profile[]) =>
      view(profiles.map(p => ({ ...p, settings: { ...p.settings, outputDir: p.settings.outputDir ?? "C:/ArcFall/downloads" } })));
    await loadWith(shown([profile("default", "Default"), profile("p2", "Music")]));

    const afterDelete = view([profile("default", "Default")]);
    ipcMock.deleteProfile.mockResolvedValue(afterDelete);
    ipcMock.getSettings.mockResolvedValue(shown(afterDelete.profiles));
    await useSettingsStore.getState().deleteProfile("p2");
    expect(useSettingsStore.getState().view?.profiles[0].settings.outputDir).toBe("C:/ArcFall/downloads");

    ipcMock.createProfile.mockResolvedValue(profile("p3", "New profile"));
    ipcMock.getSettings.mockResolvedValue(shown([profile("default", "Default"), profile("p3", "New profile")]));
    await useSettingsStore.getState().createProfile("New profile");
    expect(useSettingsStore.getState().view?.profiles.map(p => p.settings.outputDir)).toEqual([
      "C:/ArcFall/downloads",
      "C:/ArcFall/downloads"
    ]);

    useSettingsStore.setState({ importPreview: { token: "t", profiles: [] } as any });
    const afterImport = view([profile("default", "Default"), profile("p3", "New profile"), profile("p4", "Podcasts")]);
    ipcMock.importProfilesConfirm.mockResolvedValue({ outcome: "saved", view: afterImport });
    ipcMock.getSettings.mockResolvedValue(shown(afterImport.profiles));
    await useSettingsStore.getState().confirmImport();
    expect(useSettingsStore.getState().view?.profiles.every(p => p.settings.outputDir === "C:/ArcFall/downloads")).toBe(true);
  });

  describe("Smart Mode rules", () => {
    const rule = (id: string, pattern: string, over: Partial<UrlRule> = {}): UrlRule => ({
      id,
      label: "",
      pattern,
      kind: "contains",
      profileId: "p2",
      enabled: true,
      ...over
    });
    // Shown folders as settings_get resolves them; write answers carry the stored null.
    const shownFolders = (v: SettingsView): SettingsView => ({
      ...v,
      profiles: v.profiles.map(p => ({ ...p, settings: { ...p.settings, outputDir: p.settings.outputDir ?? "C:/ArcFall/downloads" } }))
    });

    it("addRule puts the rule Rust returned at the end of the list", async () => {
      await loadWith(view(twoProfiles().profiles, "default", [rule("r1", "a.com")]));
      ipcMock.addUrlRule.mockResolvedValue(rule("r2", "soundcloud.com"));
      const ok = await useSettingsStore.getState().addRule({ label: "", pattern: "soundcloud.com", kind: "contains", profileId: "p2" });
      expect(ok).toBe(true);
      expect(ipcMock.addUrlRule).toHaveBeenCalledWith({ label: "", pattern: "soundcloud.com", kind: "contains", profileId: "p2" });
      expect(useSettingsStore.getState().view?.urlRules.map(r => r.id)).toEqual(["r1", "r2"]);
    });

    it("a refused add leaves the list as it was and says why in the interface language", async () => {
      useMenuStore.setState({ language: "turkish" });
      const before = view(twoProfiles().profiles, "default", [rule("r1", "a.com")]);
      await loadWith(before);
      useMenuStore.setState({ language: "turkish" });
      ipcMock.addUrlRule.mockRejectedValue("This pattern is already in the list.");
      const ok = await useSettingsStore.getState().addRule({ label: "", pattern: "A.com", kind: "contains", profileId: "p2" });
      expect(ok).toBe(false);
      expect(useSettingsStore.getState().view?.urlRules).toEqual(before.urlRules);
      const error = useSettingsStore.getState().error;
      expect(error).toBeTruthy();
      expect(error).not.toBe("This pattern is already in the list.");
      useMenuStore.setState({ language: "english" });
    });

    it("updateRule replaces that rule in place", async () => {
      await loadWith(view(twoProfiles().profiles, "default", [rule("r1", "a.com"), rule("r2", "b.com")]));
      ipcMock.updateUrlRule.mockResolvedValue(rule("r1", "a.com", { enabled: false }));
      expect(await useSettingsStore.getState().updateRule("r1", { enabled: false })).toBe(true);
      expect(ipcMock.updateUrlRule).toHaveBeenCalledWith({ id: "r1", patch: { enabled: false } });
      expect(useSettingsStore.getState().view?.urlRules.map(r => [r.id, r.enabled])).toEqual([
        ["r1", false],
        ["r2", true]
      ]);
    });

    it("remove and move take the rule list Rust returned and keep the shown folders", async () => {
      const rules = [rule("r1", "a.com"), rule("r2", "b.com")];
      await loadWith(shownFolders(view(twoProfiles().profiles, "default", rules)));
      ipcMock.moveUrlRule.mockResolvedValue(view(twoProfiles().profiles, "default", [rules[1], rules[0]]));
      expect(await useSettingsStore.getState().moveRule("r2", true)).toBe(true);
      expect(ipcMock.moveUrlRule).toHaveBeenCalledWith({ id: "r2", up: true });
      expect(useSettingsStore.getState().view?.urlRules.map(r => r.id)).toEqual(["r2", "r1"]);
      expect(useSettingsStore.getState().view?.profiles[0].settings.outputDir).toBe("C:/ArcFall/downloads");

      ipcMock.removeUrlRule.mockResolvedValue(view(twoProfiles().profiles, "default", [rules[0]]));
      expect(await useSettingsStore.getState().removeRule("r2")).toBe(true);
      expect(ipcMock.removeUrlRule).toHaveBeenCalledWith({ id: "r2" });
      expect(useSettingsStore.getState().view?.urlRules.map(r => r.id)).toEqual(["r1"]);
      expect(useSettingsStore.getState().view?.profiles[0].settings.outputDir).toBe("C:/ArcFall/downloads");
    });

    it("addMusicPreset names the profile in the interface language and shows the new profile's folder", async () => {
      await loadWith(shownFolders(view([profile("default", "Default")])));
      useMenuStore.setState({ language: "turkish" });
      const after = view([profile("default", "Default"), profile("m", "Müzik", { audioOnly: true })], "default", [
        rule("r1", "music.youtube.com", { profileId: "m" })
      ]);
      ipcMock.addMusicPreset.mockResolvedValue(after);
      ipcMock.getSettings.mockResolvedValue(shownFolders(after));
      expect(await useSettingsStore.getState().addMusicPreset()).toBe(true);
      expect(ipcMock.addMusicPreset).toHaveBeenCalledWith({ profileName: "Müzik" });
      expect(useSettingsStore.getState().view?.urlRules).toHaveLength(1);
      expect(useSettingsStore.getState().view?.profiles.every(p => p.settings.outputDir === "C:/ArcFall/downloads")).toBe(true);
      useMenuStore.setState({ language: "english" });
    });
  });
});
