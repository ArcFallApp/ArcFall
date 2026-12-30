// @vitest-environment jsdom
// The settings window, with the Rust side (ipc) mocked and the store filled with a sample view.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AppSettings, Profile, ProfileSecretsView, ProfileSettings, SettingsView } from "../../lib/ipc/types";
import { advancedProfileDefaults } from "../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({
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
  setAutoStart: vi.fn(),
  setProfileSecret: vi.fn(),
  setProfileDanger: vi.fn(),
  dismissSecretsLost: vi.fn(),
  setStoredPreferences: vi.fn(async () => true)
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

import { SettingsWindow } from "./SettingsWindow";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useMenuStore } from "../../store/useMenu";
import { useWhatsNewStore } from "../../features/whatsNew/useWhatsNewStore";
import { useAskFormat } from "../../features/askFormat/useAskFormat";
import { translations } from "../../i18n/translations";
import { useBlockTabKey } from "../../hooks/useBlockTabKey";

const tr = translations.turkish;
const initial = useSettingsStore.getState();

const settings = (over: Partial<ProfileSettings> = {}): ProfileSettings => ({
  outputDir: "C:\\Downloads",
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
const app = (over: Partial<AppSettings> = {}): AppSettings => ({
  language: "turkish",
  maxConcurrent: 3,
  closeToTray: false,
  osNotifications: true,
  autoClearCompleted: false,
  decorations: true,
  reduceMotion: true,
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
  decorDoneSpark: true,
  ...over
});
const profile = (id: string, name: string, over: Partial<ProfileSettings> = {}): Profile => ({
  id,
  name,
  settings: settings(over)
});
const view = (appOver: Partial<AppSettings> = {}): SettingsView => ({
  version: 1,
  activeProfileId: "default",
  profiles: [profile("default", "Default"), profile("music", "Müzik", { audioOnly: true })],
  app: app(appOver),
  urlRules: [],
  defaults: { profile: settings({ outputDir: null }), app: app() },
  secrets: {},
  secretsLost: false
});
const NO_SECRETS: ProfileSecretsView = {
  videoPassword: "none",
  password: "none",
  username: "none",
  usernameText: "",
  proxy: "none",
  proxyDisplay: "",
  headers: "none"
};
const withSecrets = (v: SettingsView, over: Partial<ProfileSecretsView>, lost = false): SettingsView => ({
  ...v,
  secrets: { default: { ...NO_SECRETS, ...over } },
  secretsLost: lost
});

const openWith = (v: SettingsView, section: Parameters<typeof initial.openSettings>[0] = {}) => {
  act(() => {
    useSettingsStore.setState({ view: v });
    useSettingsStore.getState().openSettings(section);
  });
};

const renderWindow = () => render(<SettingsWindow clipboardEnabled={false} onToggleClipboard={vi.fn()} />);

describe("SettingsWindow", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useSettingsStore.setState(initial, true);
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => cleanup());

  it("at the Simple level the menu has General and App but not Download or Network", () => {
    openWith(view());
    renderWindow();
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("button", { name: tr["settings.section.general.title"] })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: tr["settings.section.app.title"] })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: tr["settings.section.download.title"] })).toBeNull();
    expect(within(nav).queryByRole("button", { name: tr["settings.section.network.title"] })).toBeNull();
  });

  it("an empty video password is masked until the eye button reveals it", () => {
    openWith(view({ settingsLevel: "advanced" }), { section: "login" });
    renderWindow();
    const input = screen.getByLabelText(tr["settings.row.videoPassword.title"]) as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: tr["settings.password.show"] }));
    expect(input.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: tr["settings.password.hide"] }));
    expect(input.type).toBe("password");
  });

  it("a new video password goes to Rust's secret command on blur, never through the profile patch", async () => {
    ipcMock.setProfileSecret.mockResolvedValue(withSecrets(view({ settingsLevel: "advanced" }), { videoPassword: "saved" }));
    openWith(view({ settingsLevel: "advanced" }), { section: "login" });
    renderWindow();
    const input = screen.getByLabelText(tr["settings.row.videoPassword.title"]);
    fireEvent.change(input, { target: { value: "gizli" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(ipcMock.setProfileSecret).toHaveBeenCalledWith({ id: "default", field: "videoPassword", value: "gizli" })
    );
    // Rust's answer: saved, shown without any value.
    const row = document.querySelector('[data-row="videoPassword"]') as HTMLElement;
    await waitFor(() => expect(within(row).getByText(tr["settings.secret.saved"], { exact: false })).toBeTruthy());
    expect(row.textContent).not.toContain("gizli");
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("a saved password shows no input and no value; the view the UI gets has no password at all", () => {
    const v = withSecrets(view({ settingsLevel: "expert" }), { videoPassword: "saved", password: "saved", username: "saved", usernameText: "ali" });
    expect(JSON.stringify(v.profiles)).not.toMatch(/videoPassword|"password"|"proxy"|"username"/);
    openWith(v, { section: "login" });
    renderWindow();
    for (const id of ["videoPassword", "password"]) {
      const row = document.querySelector(`[data-row="${id}"]`) as HTMLElement;
      expect(within(row).queryByRole("textbox")).toBeNull();
      expect(row.querySelector("input")).toBeNull();
      expect(within(row).getByText(tr["settings.secret.saved"], { exact: false })).toBeTruthy();
    }
    const user = document.querySelector('[data-row="username"]') as HTMLElement;
    expect(within(user).getByText("ali")).toBeTruthy();
  });

  it("Change opens an empty field whose value is sent; Clear sends an empty value", async () => {
    const v = withSecrets(view({ settingsLevel: "advanced" }), { videoPassword: "saved" });
    ipcMock.setProfileSecret.mockResolvedValue(v);
    openWith(v, { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="videoPassword"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.secret.change"] }));
    const input = within(row).getByLabelText(tr["settings.row.videoPassword.title"]) as HTMLInputElement;
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "yeni" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(ipcMock.setProfileSecret).toHaveBeenCalledWith({ id: "default", field: "videoPassword", value: "yeni" }));
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.secret.clear"] }));
    await waitFor(() => expect(ipcMock.setProfileSecret).toHaveBeenCalledWith({ id: "default", field: "videoPassword", value: "" }));
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("Change left empty goes back to the saved state without sending anything", async () => {
    openWith(withSecrets(view({ settingsLevel: "advanced" }), { videoPassword: "saved" }), { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="videoPassword"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.secret.change"] }));
    fireEvent.blur(within(row).getByLabelText(tr["settings.row.videoPassword.title"]));
    await waitFor(() => expect(within(row).getByText(tr["settings.secret.saved"], { exact: false })).toBeTruthy());
    expect(ipcMock.setProfileSecret).not.toHaveBeenCalled();
  });

  it("Rust's refusal of a secret stays under the field in the interface language", async () => {
    ipcMock.setProfileSecret.mockRejectedValue(new Error("The password must be at most 256 characters, on one line."));
    openWith(view({ settingsLevel: "expert" }), { section: "login" });
    renderWindow();
    const input = screen.getByLabelText(tr["settings.row.password.title"]);
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.blur(input);
    const row = document.querySelector('[data-row="password"]') as HTMLElement;
    await waitFor(() => expect(within(row).getByRole("alert").textContent).toContain("256"));
    expect(within(row).getByRole("alert").textContent).not.toContain("must be");
  });

  it("an unreadable secret says to enter it again and still offers Change and Clear", () => {
    openWith(withSecrets(view({ settingsLevel: "advanced" }), { videoPassword: "unreadable" }), { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="videoPassword"]') as HTMLElement;
    expect(within(row).getByText(tr["settings.secret.unreadable"])).toBeTruthy();
    expect(within(row).getByRole("button", { name: tr["settings.secret.change"] })).toBeTruthy();
    expect(within(row).getByRole("button", { name: tr["settings.secret.clear"] })).toBeTruthy();
  });

  it("a saved password without a user name warns that yt-dlp needs both", () => {
    openWith(withSecrets(view({ settingsLevel: "expert" }), { password: "saved" }), { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="password"]') as HTMLElement;
    expect(within(row).getByText(tr["settings.secret.usernameMissing"])).toBeTruthy();
  });

  it("a saved user name without a password warns that it is not sent alone", () => {
    openWith(withSecrets(view({ settingsLevel: "expert" }), { username: "saved", usernameText: "me" }), { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="username"]') as HTMLElement;
    expect(within(row).getByText(tr["settings.secret.passwordMissing"])).toBeTruthy();
  });

  it("the proxy shows Rust's display string with its user info hidden", () => {
    openWith(withSecrets(view({ settingsLevel: "advanced" }), { proxy: "saved", proxyDisplay: "http://●●●@h:1" }), { section: "network" });
    renderWindow();
    const row = document.querySelector('[data-row="proxy"]') as HTMLElement;
    expect(within(row).getByText("http://●●●@h:1")).toBeTruthy();
    expect(row.querySelector("input")).toBeNull();
  });

  it("a new proxy is hidden while typed, since it may hold a user name and password", () => {
    openWith(view({ settingsLevel: "advanced" }), { section: "network" });
    renderWindow();
    const row = document.querySelector('[data-row="proxy"]') as HTMLElement;
    expect((row.querySelector("input") as HTMLInputElement).type).toBe("password");
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.password.show"] }));
    expect((row.querySelector("input") as HTMLInputElement).type).toBe("text");
  });

  it("lost secrets show a banner whose close button tells Rust", async () => {
    const v = withSecrets(view(), {}, true);
    ipcMock.dismissSecretsLost.mockResolvedValue({ ...v, secretsLost: false });
    openWith(v);
    renderWindow();
    const banner = screen.getByText(tr["settings.secrets.lost"]);
    expect(banner).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: tr["settings.secrets.lostDismiss"] }));
    await waitFor(() => expect(ipcMock.dismissSecretsLost).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(tr["settings.secrets.lost"])).toBeNull());
  });

  it("the cookie file row asks Rust to open the dialog; Clear clears it", async () => {
    ipcMock.pickProfileFile.mockResolvedValue(profile("default", "Default", { cookieFile: "C:\\c.txt" }));
    ipcMock.clearProfileFile.mockResolvedValue(profile("default", "Default"));
    openWith(view({ settingsLevel: "advanced" }), { section: "login" });
    renderWindow();
    const row = document.querySelector('[data-row="cookieFile"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.file.choose"] }));
    await waitFor(() => expect(ipcMock.pickProfileFile).toHaveBeenCalledWith({ id: "default", which: "cookieFile" }));
    await waitFor(() => expect(within(row).getByDisplayValue("C:\\c.txt")).toBeTruthy());
    fireEvent.click(within(row).getByRole("button", { name: tr["settings.file.clear"] }));
    await waitFor(() => expect(ipcMock.clearProfileFile).toHaveBeenCalledWith({ id: "default", which: "cookieFile" }));
  });

  it("the archive file row shows the default file when none is chosen", () => {
    openWith(view({ settingsLevel: "advanced" }), { section: "archive" });
    renderWindow();
    const row = document.querySelector('[data-row="archiveFile"]') as HTMLElement;
    expect(within(row).getByDisplayValue(tr["settings.file.archiveDefault"])).toBeTruthy();
    expect((within(row).getByRole("button", { name: tr["settings.file.clear"] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("choosing a category to mark takes it out of the cut list in one patch", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default", { sponsorBlock: true, sponsorBlockRemove: [], sponsorBlockMark: ["sponsor"] }));
    const v = view({ settingsLevel: "advanced" });
    v.profiles[0] = profile("default", "Default", { sponsorBlock: true });
    openWith(v, { section: "sponsorblock" });
    renderWindow();
    const row = document.querySelector('[data-row="sponsorBlockMark"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("checkbox", { name: tr["settings.option.sponsorCategory.sponsor"] }));
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({
        id: "default",
        patch: { sponsorBlockMark: ["sponsor"], sponsorBlockRemove: [] }
      })
    );
  });

  it("an inactive row stays editable and says why it has no effect", () => {
    openWith(view({ settingsLevel: "advanced" }), { section: "sponsorblock" });
    renderWindow();
    const row = document.querySelector('[data-row="sponsorBlockRemove"]') as HTMLElement;
    expect(within(row).getByText(tr["settings.inactive.needSponsorBlock"])).toBeTruthy();
    expect((within(row).getByRole("checkbox", { name: tr["settings.option.sponsorCategory.intro"] }) as HTMLInputElement).disabled).toBe(false);
    const active = document.querySelector('[data-row="sponsorBlock"]') as HTMLElement;
    expect(within(active).queryByText(tr["settings.inactive.needSponsorBlock"])).toBeNull();
  });

  it("a switch writes its field to the profile being edited", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default", { audioOnly: true }));
    openWith(view());
    renderWindow();
    fireEvent.click(screen.getByRole("switch", { name: tr["settings.row.audioOnly.title"] }));
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { audioOnly: true } })
    );
  });

  it("the folder split row is gone", () => {
    openWith(view());
    renderWindow();
    expect(document.querySelector('[data-row="folderSplit"]')).toBeNull();
  });

  it("the file name row shows the same box", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default"));
    openWith(view());
    renderWindow();
    const nameRow = document.querySelector('[data-row="fileName"]') as HTMLElement;
    const editor = within(nameRow).getByTestId("file-name-editor");
    expect(within(editor).getByTestId("file-name-box")).toBeTruthy();
    fireEvent.focus(within(editor).getByPlaceholderText(tr["fileName.search"]));
    fireEvent.click(screen.getAllByRole("option").find(o => o.getAttribute("data-name") === tr["fileName.field.id"])!);
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({
        id: "default",
        patch: { fileName: [{ kind: "field", field: "title" }, { kind: "field", field: "id" }] }
      })
    );
  });

  it("Escape closes a pill's bubble and leaves the settings window open", () => {
    openWith(view());
    renderWindow();
    const editor = screen.getByTestId("file-name-editor");
    fireEvent.click(within(editor).getByRole("button", { name: tr["fileName.field.title"] }));
    expect(screen.getByRole("dialog", { name: tr["fileName.field.title"] })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: tr["fileName.field.title"] })).toBeNull();
    expect(useSettingsStore.getState().open).toBe(true);
  });

  it("edits the profile the window was opened for, not the active one", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("music", "Müzik", { audioOnly: false }));
    openWith(view(), { profileId: "music" });
    renderWindow();
    const sw = screen.getByRole("switch", { name: tr["settings.row.audioOnly.title"] });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "music", patch: { audioOnly: false } })
    );
  });

  it("the flag label is hidden at Simple and shown at Advanced", () => {
    openWith(view());
    const { unmount } = renderWindow();
    expect(screen.queryByText("-x")).toBeNull();
    unmount();
    openWith(view({ settingsLevel: "advanced" }));
    renderWindow();
    expect(screen.getByText("-x")).toBeTruthy();
  });

  it("search finds a row above the level and offers to switch to that level", () => {
    openWith(view());
    renderWindow();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "güncelleme" } });
    expect(screen.getByText(tr["settings.row.updateChannel.title"])).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gelişmiş seviyesine geç" })).toBeTruthy();
  });

  it("a search with no match says so", () => {
    openWith(view());
    renderWindow();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzzqqq" } });
    expect(screen.getByText(tr["settings.window.noMatch"])).toBeTruthy();
  });

  it("picking a browser for cookies stores it; the switch waits for a browser", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default", { cookiesBrowser: "firefox" }));
    openWith(view(), { section: "login" });
    renderWindow();
    const sw = screen.getByRole("switch", { name: tr["settings.row.browserCookiesOn.title"] });
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(tr["settings.row.browserCookies.title"]), { target: { value: "firefox" } });
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { cookiesBrowser: "firefox" } })
    );
  });

  it("the control of a 'soon' row is disabled", () => {
    openWith(view(), { section: "playlists" });
    renderWindow();
    const sw = screen.getByRole("switch", { name: tr["settings.row.pickPlaylistItems.title"] });
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(sw.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(sw);
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("a refused text value shows Rust's message and puts the stored value back", async () => {
    ipcMock.updateProfile.mockRejectedValue("Subtitle languages may hold only letters, digits, commas.");
    openWith(view(), { section: "subtitles" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.subLangs.title"] }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "-o" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(screen.getByText("Subtitle languages may hold only letters, digits, commas.")).toBeTruthy()
    );
    expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { subLangs: "-o" } });
    expect(input.value).toBe("en");
  });

  it("an unchanged text value is not sent", () => {
    openWith(view(), { section: "subtitles" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.subLangs.title"] });
    fireEvent.blur(input);
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("with the main switch off the decoration rows cannot be changed, and keep their value", () => {
    openWith(view({ settingsLevel: "advanced", decorations: false, decorTurukSnow: true }), { section: "app" });
    renderWindow();
    const sw = screen.getByRole("switch", { name: tr["settings.row.decorTurukSnow.title"] }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(ipcMock.updateAppSettings).not.toHaveBeenCalled();
    expect((screen.getByRole("combobox", { name: tr["settings.row.decorUrlSnow.title"] }) as HTMLSelectElement).disabled).toBe(true);
    // Each waiting row says why.
    const row = document.querySelector('[data-row="decorTurukSnow"]') as HTMLElement;
    expect(row.textContent).toContain(tr["settings.needs.decorations"]);
  });

  it("with Special days off the moments row waits too; the other decoration rows do not", () => {
    openWith(view({ settingsLevel: "advanced", decorSpecialDays: false }), { section: "app" });
    renderWindow();
    const moments = screen.getByRole("switch", { name: tr["settings.row.decorMoments.title"] }) as HTMLButtonElement;
    expect(moments.disabled).toBe(true);
    fireEvent.click(moments);
    expect(ipcMock.updateAppSettings).not.toHaveBeenCalled();
    expect((screen.getByRole("switch", { name: tr["settings.row.decorDoneSpark.title"] }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("with the main switch on a decoration row writes its own field", async () => {
    ipcMock.updateAppSettings.mockResolvedValue(app({ settingsLevel: "advanced", decorTurukSnow: false }));
    openWith(view({ settingsLevel: "advanced" }), { section: "app" });
    renderWindow();
    fireEvent.click(screen.getByRole("switch", { name: tr["settings.row.decorTurukSnow.title"] }));
    await waitFor(() => expect(ipcMock.updateAppSettings).toHaveBeenCalledWith({ decorTurukSnow: false }));
    fireEvent.change(screen.getByRole("combobox", { name: tr["settings.row.decorUrlSnow.title"] }), { target: { value: "still" } });
    await waitFor(() => expect(ipcMock.updateAppSettings).toHaveBeenCalledWith({ decorUrlSnow: "still" }));
  });

  it("the level selector stores the chosen level", async () => {
    ipcMock.updateAppSettings.mockResolvedValue(app({ settingsLevel: "expert" }));
    openWith(view());
    renderWindow();
    fireEvent.click(screen.getByRole("radio", { name: "Uzman" }));
    await waitFor(() => expect(ipcMock.updateAppSettings).toHaveBeenCalledWith({ settingsLevel: "expert" }));
  });

  it("at Expert, Components shows the warning strip", () => {
    openWith(view({ settingsLevel: "expert" }), { section: "components" });
    renderWindow();
    expect(screen.getByText(tr["settings.window.dangerStrip"])).toBeTruthy();
  });

  it("Escape closes the window", () => {
    openWith(view());
    renderWindow();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useSettingsStore.getState().open).toBe(false);
  });

  it("Ctrl+, does not open the window under What's new", () => {
    act(() => {
      useSettingsStore.setState({ view: view() });
      useWhatsNewStore.setState({ open: true });
    });
    renderWindow();
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(useSettingsStore.getState().open).toBe(false);
    act(() => useWhatsNewStore.setState({ open: false }));
  });

  it("Ctrl+, does not open the window under the format window", () => {
    act(() => {
      useSettingsStore.setState({ view: view() });
      useAskFormat.setState({ queue: [{ url: "https://example.com/v", profileId: "default", steps: { parts: false, format: true } }] });
    });
    renderWindow();
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(useSettingsStore.getState().open).toBe(false);
    act(() => useAskFormat.setState({ queue: [] }));
  });

  it("Escape with the profile list open closes only the list", () => {
    openWith(view());
    renderWindow();
    const toggle = screen.getByRole("button", { expanded: false, name: /Default/ });
    fireEvent.click(toggle);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(useSettingsStore.getState().open).toBe(true);
    expect(document.activeElement).toBe(toggle);
  });

  it("with the format window above, Escape leaves the profile list alone", () => {
    openWith(view());
    renderWindow();
    const toggle = screen.getByRole("button", { expanded: false, name: /Default/ });
    fireEvent.click(toggle);
    expect(screen.getByRole("listbox")).toBeTruthy();
    act(() => useAskFormat.setState({ queue: [{ url: "https://example.com/v", profileId: "default", steps: { parts: false, format: true } }] }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(toggle, { key: "Escape" });
    // The format window (above) takes Escape; the list below stays as it was.
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(useSettingsStore.getState().open).toBe(true);
    act(() => useAskFormat.setState({ queue: [] }));
  });

  it("Escape with the export panel open closes only the panel", () => {
    openWith(view(), { section: "profiles" });
    renderWindow();
    const toggle = screen.getByRole("button", { name: tr["settings.profiles.exportButton"] });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(useSettingsStore.getState().open).toBe(true);
  });

  it("opening moves focus into the window and closing gives it back", async () => {
    const before = document.createElement("button");
    document.body.appendChild(before);
    before.focus();
    act(() => useSettingsStore.setState({ view: view() }));
    renderWindow();
    act(() => useSettingsStore.getState().openSettings({}));
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    act(() => useSettingsStore.getState().close());
    await waitFor(() => expect(document.activeElement).toBe(before));
    before.remove();
  });

  it("Tab and Shift+Tab stay inside the window", async () => {
    openWith(view());
    renderWindow();
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex='0']")
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    // Focus lost to the page (body) comes back to the window on the next Tab.
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("Tab moves to the next control even with the app's Tab blocker on", async () => {
    function Blocker() {
      useBlockTabKey();
      return null;
    }
    openWith(view());
    render(<Blocker />);
    renderWindow();
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex='0']")
    );
    // From the panel itself (where opening puts focus) Tab goes to the first control.
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(focusables[0]);
    fireEvent.keyDown(focusables[0], { key: "Tab" });
    expect(document.activeElement).toBe(focusables[1]);
    fireEvent.keyDown(focusables[1], { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(focusables[0]);
  });

  it("Ctrl+, opens the window", () => {
    act(() => useSettingsStore.setState({ view: view() }));
    renderWindow();
    expect(useSettingsStore.getState().open).toBe(false);
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(useSettingsStore.getState().open).toBe(true);
  });
});

describe("SettingsWindow dangerous rows (3b-2)", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useSettingsStore.setState(initial, true);
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => cleanup());

  const expert = () => view({ settingsLevel: "expert" });
  const savedWith = (over: Partial<ProfileSettings>): SettingsView => {
    const v = expert();
    return { ...v, profiles: v.profiles.map(p => (p.id === "default" ? { ...p, settings: { ...p.settings, ...over } } : p)) };
  };
  const rowEl = (id: string) => document.querySelector(`[data-row="${id}"]`) as HTMLElement;

  it("a command after download goes to Rust's confirmation command on blur, never through the profile patch", async () => {
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "saved", view: savedWith({ execAfter: "echo {}" }) });
    openWith(expert(), { section: "scripts" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.execAfter.title"] }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "echo {}" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(ipcMock.setProfileDanger).toHaveBeenCalledWith({ id: "default", field: "execAfter", value: "echo {}" })
    );
    await waitFor(() => expect(useSettingsStore.getState().view?.profiles[0].settings.execAfter).toBe("echo {}"));
    expect(input.value).toBe("echo {}");
    expect(within(rowEl("execAfter")).queryByRole("alert")).toBeNull();
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("Cancel in Rust's window puts the stored value back without an error", async () => {
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "cancelled" });
    openWith(savedWith({ execBefore: "eski" }), { section: "scripts" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.execBefore.title"] }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "yeni" } });
    fireEvent.blur(input);
    await waitFor(() => expect(ipcMock.setProfileDanger).toHaveBeenCalled());
    await waitFor(() => expect(input.value).toBe("eski"));
    expect(within(rowEl("execBefore")).queryByRole("alert")).toBeNull();
    expect(useSettingsStore.getState().error).toBeNull();
  });

  it("Rust's refusal of raw arguments shows under the field in the interface language", async () => {
    ipcMock.setProfileDanger.mockRejectedValue("ArcFall does not allow --exec in the raw arguments.");
    openWith(expert(), { section: "expert" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.rawArgs.title"] }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "--exe=calc" } });
    fireEvent.blur(input);
    await waitFor(() => expect(within(rowEl("rawArgs")).getByRole("alert").textContent).toContain("--exec"));
    expect(within(rowEl("rawArgs")).getByRole("alert").textContent).not.toContain("does not allow");
    expect(input.value).toBe("");
  });

  it("turning certificate checks off asks Rust's confirmation command; the switch waits meanwhile", async () => {
    let answer: (v: unknown) => void = () => {};
    ipcMock.setProfileDanger.mockReturnValue(new Promise(r => (answer = r)));
    openWith(expert(), { section: "network" });
    renderWindow();
    const sw = screen.getByRole("switch", { name: tr["settings.row.noCheckCertificates.title"] }) as HTMLButtonElement;
    fireEvent.click(sw);
    await waitFor(() =>
      expect(ipcMock.setProfileDanger).toHaveBeenCalledWith({ id: "default", field: "noCheckCertificates", value: true })
    );
    expect(sw.disabled).toBe(true);
    await act(async () => answer({ outcome: "saved", view: savedWith({ noCheckCertificates: true }) }));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(sw.disabled).toBe(false);
    expect(ipcMock.updateProfile).not.toHaveBeenCalled();
  });

  it("the five dangerous rows carry the warning mark and only Expert shows them", () => {
    openWith(expert(), { section: "network" });
    const { unmount } = renderWindow();
    expect(within(rowEl("noCheckCertificates")).getByRole("img", { name: tr["settings.window.danger"] })).toBeTruthy();
    expect(within(rowEl("headers")).queryByRole("img", { name: tr["settings.window.danger"] })).toBeNull();
    unmount();
    for (const [section, ids] of [
      ["scripts", ["execBefore", "execAfter"]],
      ["expert", ["rawArgs", "postprocessorArgs"]]
    ] as const) {
      openWith(expert(), { section });
      const r = renderWindow();
      for (const id of ids) expect(within(rowEl(id)).getByRole("img", { name: tr["settings.window.danger"] }), id).toBeTruthy();
      expect(screen.getByText(tr["settings.window.dangerStrip"])).toBeTruthy();
      r.unmount();
    }
    openWith(view({ settingsLevel: "advanced" }), { section: "network" });
    renderWindow();
    for (const id of ["noCheckCertificates", "headers", "execAfter", "rawArgs", "postprocessorArgs", "extractorArgs"]) {
      expect(document.querySelector(`[data-row="${id}"]`), id).toBeNull();
    }
  });

  it("saved headers show only 'saved'; new headers go to Rust's secret command", async () => {
    const saved = withSecrets(expert(), { headers: "saved" });
    expect(JSON.stringify(saved.profiles)).not.toMatch(/headers/);
    openWith(saved, { section: "network" });
    const { unmount } = renderWindow();
    expect(within(rowEl("headers")).getByText(tr["settings.secret.saved"], { exact: false })).toBeTruthy();
    expect(rowEl("headers").querySelector("textarea, input")).toBeNull();
    unmount();
    ipcMock.setProfileSecret.mockResolvedValue(saved);
    openWith(expert(), { section: "network" });
    renderWindow();
    const box = within(rowEl("headers")).getByLabelText(tr["settings.row.headers.title"]) as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    fireEvent.change(box, { target: { value: "Authorization: Bearer gizli-tok3n\nX-A: b" } });
    // Enter makes a new line in this field; it does not send.
    fireEvent.keyDown(box, { key: "Enter" });
    expect(ipcMock.setProfileSecret).not.toHaveBeenCalled();
    fireEvent.blur(box);
    await waitFor(() =>
      expect(ipcMock.setProfileSecret).toHaveBeenCalledWith({ id: "default", field: "headers", value: "Authorization: Bearer gizli-tok3n\nX-A: b" })
    );
    await waitFor(() => expect(within(rowEl("headers")).getByText(tr["settings.secret.saved"], { exact: false })).toBeTruthy());
    expect(rowEl("headers").textContent).not.toContain("gizli-tok3n");
  });

  it("hidden headers cannot be copied or cut; a refusal keeps the typed lines to fix", async () => {
    ipcMock.setProfileSecret.mockRejectedValue(
      "Each header must be one line Name: Value: at most 20 headers, names up to 64 letters, digits or !#$%&'*+-.^_`|~, values up to 2048 characters."
    );
    openWith(expert(), { section: "network" });
    renderWindow();
    const box = within(rowEl("headers")).getByLabelText(tr["settings.row.headers.title"]) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Authorization: Bearer x\nbad line" } });
    // Like a password field: the dots cannot be copied out.
    expect(fireEvent.copy(box)).toBe(false);
    expect(fireEvent.cut(box)).toBe(false);
    fireEvent.blur(box);
    await waitFor(() => expect(within(rowEl("headers")).getByRole("alert")).toBeTruthy());
    const again = within(rowEl("headers")).getByLabelText(tr["settings.row.headers.title"]) as HTMLTextAreaElement;
    expect(again.value).toBe("Authorization: Bearer x\nbad line");
    expect(again.style.getPropertyValue("-webkit-text-security") || (again.style as any).WebkitTextSecurity).toBe("disc");
  });

  it("a text edit that only adds spaces shows the value as stored", async () => {
    // A dangerous row is not shown ahead of Rust's answer: the stored value does not change.
    const stored = "cmd /c echo {}";
    const v = view({ settingsLevel: "expert" });
    v.profiles[0] = profile("default", "Default", { execAfter: stored });
    ipcMock.setProfileDanger.mockResolvedValue({ outcome: "saved", view: v });
    openWith(v, { section: "scripts" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.execAfter.title"] }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: `  ${stored} ` } });
    fireEvent.blur(input);
    await waitFor(() => expect(ipcMock.setProfileDanger).toHaveBeenCalled());
    // Rust trims it: the field shows the value as stored, without the spaces.
    await waitFor(() => expect(input.value).toBe(stored));
  });

  it("extractor arguments are a plain profile value", async () => {
    ipcMock.updateProfile.mockResolvedValue(profile("default", "Default", { extractorArgs: "youtube:player_client=web" }));
    openWith(expert(), { section: "expert" });
    renderWindow();
    const input = screen.getByRole("textbox", { name: tr["settings.row.extractorArgs.title"] });
    fireEvent.change(input, { target: { value: "youtube:player_client=web" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(ipcMock.updateProfile).toHaveBeenCalledWith({ id: "default", patch: { extractorArgs: "youtube:player_client=web" } })
    );
    expect(ipcMock.setProfileDanger).not.toHaveBeenCalled();
  });
});
