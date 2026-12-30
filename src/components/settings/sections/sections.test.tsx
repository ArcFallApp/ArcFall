// @vitest-environment jsdom
// Profiles and About sections of the settings window, and the decorations switch.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AppSettings, Profile, ProfileSettings, SettingsView } from "../../../lib/ipc/types";
import { advancedProfileDefaults } from "../../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateProfile: vi.fn(),
  setProfileOutputDir: vi.fn(),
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
  setStoredPreferences: vi.fn(async () => true)
}));
vi.mock("../../../lib/ipc", () => ({ ipc: ipcMock }));
vi.mock("../../year/Snowfall", () => ({ Snowfall: () => <div data-testid="snowfall" /> }));
vi.mock("../../year/SnowmanTooltip", () => ({ SnowmanTooltip: () => <div data-testid="snowman" /> }));

import { SettingsWindow } from "../SettingsWindow";
import { Decorations } from "../../year/Decorations";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import { useWhatsNewStore } from "../../../features/whatsNew/useWhatsNewStore";
import { useMenuStore } from "../../../store/useMenu";
import { translations } from "../../../i18n/translations";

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
  decorDoneSpark: true,
  ...over
});
const profile = (id: string, name: string): Profile => ({ id, name, settings: settings() });
const view = (appOver: Partial<AppSettings> = {}): SettingsView => ({
  version: 1,
  activeProfileId: "default",
  profiles: [profile("default", "Default"), profile("music", "Müzik")],
  app: app(appOver),
  urlRules: [],
  defaults: { profile: settings({ outputDir: null }), app: app() },
  secrets: {},
  secretsLost: false
});

const openAt = (section: "profiles" | "about") => {
  act(() => {
    useSettingsStore.setState({ view: view() });
    useSettingsStore.getState().openSettings({ section });
  });
  render(<SettingsWindow clipboardEnabled={false} onToggleClipboard={vi.fn()} />);
};

const manageRow = (name: string) => screen.getByTestId(`profile-row-${name}`);

describe("Profiles section", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useSettingsStore.setState(initial, true);
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => cleanup());

  it("export sends only the profiles left ticked", async () => {
    ipcMock.exportProfiles.mockResolvedValue(true);
    openAt("profiles");
    fireEvent.click(screen.getByRole("button", { name: tr["settings.profiles.exportButton"] }));
    const confirm = screen.getByRole("button", { name: tr["settings.profiles.exportConfirm"] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Müzik" }));
    fireEvent.click(confirm);
    await waitFor(() => expect(ipcMock.exportProfiles).toHaveBeenCalledWith({ ids: ["default"] }));
  });

  it("export is disabled when no profile is ticked", () => {
    openAt("profiles");
    fireEvent.click(screen.getByRole("button", { name: tr["settings.profiles.exportButton"] }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Müzik" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Default" }));
    expect((screen.getByRole("button", { name: tr["settings.profiles.exportConfirm"] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("the import preview names each profile's final name and imports with the token", async () => {
    ipcMock.importProfilesConfirm.mockResolvedValue({ outcome: "saved", view: view() });
    openAt("profiles");
    act(() =>
      useSettingsStore.setState({
        importPreview: { token: "tok-1", profiles: [{ name: "Müzik", finalName: "Müzik (2)", droppedFields: 2, danger: [] }], skipped: 1, rules: 0, rulesWithoutProfile: 0, rulesSkipped: 0 }
      })
    );
    const dialog = screen.getByRole("dialog", { name: tr["settings.profiles.previewTitle"] });
    expect(within(dialog).getByText("Müzik → Müzik (2)")).toBeTruthy();
    expect(within(dialog).getByText("2 ayar uygulanamadı, varsayılan kaldı.")).toBeTruthy();
    expect(within(dialog).getByText("Dosyadaki 1 profilin adı kullanılamadığı için dışarıda bırakıldı.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: tr["settings.profiles.importConfirm"] }));
    await waitFor(() => expect(ipcMock.importProfilesConfirm).toHaveBeenCalledWith({ token: "tok-1", picks: [] }));
  });

  it("the import preview says how many Smart Mode rules come along", () => {
    openAt("profiles");
    act(() =>
      useSettingsStore.setState({
        importPreview: { token: "t", profiles: [{ name: "A", finalName: "A", droppedFields: 0, danger: [] }], skipped: 0, rules: 3, rulesWithoutProfile: 1, rulesSkipped: 2 }
      })
    );
    const dialog = screen.getByRole("dialog", { name: tr["settings.profiles.previewTitle"] });
    expect(within(dialog).getByText("3 kural")).toBeTruthy();
    expect(within(dialog).getByText("1 kural profilsiz kaldı (kapalı gelecek)")).toBeTruthy();
    expect(within(dialog).getByText("2 kural atlandı")).toBeTruthy();
  });

  it("an import without rules says nothing about rules", () => {
    openAt("profiles");
    act(() =>
      useSettingsStore.setState({
        importPreview: { token: "t", profiles: [{ name: "A", finalName: "A", droppedFields: 0, danger: [] }], skipped: 0, rules: 0, rulesWithoutProfile: 0, rulesSkipped: 0 }
      })
    );
    const dialog = screen.getByRole("dialog", { name: tr["settings.profiles.previewTitle"] });
    expect(within(dialog).queryByText(/kural/)).toBeNull();
  });

  it("the import preview lists each dangerous value unticked and sends only the ticked ones", async () => {
    ipcMock.importProfilesConfirm.mockResolvedValueOnce({ outcome: "cancelled" }).mockResolvedValueOnce({ outcome: "saved", view: view() });
    openAt("profiles");
    act(() =>
      useSettingsStore.setState({
        importPreview: {
          token: "tok-2",
          profiles: [
            { name: "A", finalName: "A", droppedFields: 0, danger: [{ field: "noCheckCertificates", value: true }, { field: "execAfter", value: "calc {}" }] },
            { name: "B", finalName: "B (2)", droppedFields: 0, danger: [{ field: "rawArgs", value: "--write-comments" }] }
          ],
          skipped: 0,
          rules: 0,
          rulesWithoutProfile: 0,
          rulesSkipped: 0
        }
      })
    );
    const dialog = screen.getByRole("dialog", { name: tr["settings.profiles.previewTitle"] });
    expect(within(dialog).getByText(tr["settings.profiles.dangerNote"])).toBeTruthy();
    // The whole value is shown, as Rust will store it.
    expect(within(dialog).getByText("calc {}")).toBeTruthy();
    expect(within(dialog).getByText("--write-comments")).toBeTruthy();
    const boxes = within(dialog).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(3);
    expect(boxes.every(b => !b.checked)).toBe(true);
    const exec = within(dialog).getByRole("checkbox", { name: new RegExp(tr["settings.row.execAfter.title"]) });
    fireEvent.click(exec);
    fireEvent.click(within(dialog).getByRole("button", { name: tr["settings.profiles.importConfirm"] }));
    await waitFor(() =>
      expect(ipcMock.importProfilesConfirm).toHaveBeenCalledWith({ token: "tok-2", picks: [{ profile: 0, field: "execAfter" }] })
    );
    // Cancel in Rust's window: the preview stays with the ticks as they were.
    await waitFor(() => expect((within(dialog).getByRole("checkbox", { name: new RegExp(tr["settings.row.execAfter.title"]) }) as HTMLInputElement).checked).toBe(true));
    expect(screen.getByRole("dialog", { name: tr["settings.profiles.previewTitle"] })).toBeTruthy();
    fireEvent.click(exec);
    fireEvent.click(within(dialog).getByRole("button", { name: tr["settings.profiles.importConfirm"] }));
    await waitFor(() => expect(ipcMock.importProfilesConfirm).toHaveBeenLastCalledWith({ token: "tok-2", picks: [] }));
    await waitFor(() => expect(useSettingsStore.getState().importPreview).toBeNull());
  });

  it("cancelling the preview imports nothing", () => {
    openAt("profiles");
    act(() =>
      useSettingsStore.setState({ importPreview: { token: "t", profiles: [{ name: "A", finalName: "A", droppedFields: 0, danger: [] }], skipped: 0, rules: 0, rulesWithoutProfile: 0, rulesSkipped: 0 } })
    );
    fireEvent.click(screen.getByRole("button", { name: tr["settings.profiles.cancel"] }));
    expect(useSettingsStore.getState().importPreview).toBeNull();
    expect(ipcMock.importProfilesConfirm).not.toHaveBeenCalled();
  });

  it("Default can be neither renamed nor deleted; another profile can", () => {
    openAt("profiles");
    const def = manageRow("default");
    expect(within(def).queryByRole("button", { name: tr["settings.profiles.delete"] })).toBeNull();
    expect(within(def).queryByRole("button", { name: tr["settings.profiles.rename"] })).toBeNull();
    const music = manageRow("music");
    expect(within(music).getByRole("button", { name: tr["settings.profiles.delete"] })).toBeTruthy();
    expect(within(music).getByRole("button", { name: tr["settings.profiles.rename"] })).toBeTruthy();
  });

  it("delete asks first, then deletes", async () => {
    ipcMock.deleteProfile.mockResolvedValue({ ...view(), profiles: [profile("default", "Default")] });
    openAt("profiles");
    fireEvent.click(within(manageRow("music")).getByRole("button", { name: tr["settings.profiles.delete"] }));
    expect(ipcMock.deleteProfile).not.toHaveBeenCalled();
    fireEvent.click(within(manageRow("music")).getByRole("button", { name: tr["settings.profiles.deleteYes"] }));
    await waitFor(() => expect(ipcMock.deleteProfile).toHaveBeenCalledWith({ id: "music" }));
  });

  it("rename sends the new name on Enter", async () => {
    ipcMock.renameProfile.mockResolvedValue(profile("music", "Şarkılar"));
    openAt("profiles");
    fireEvent.click(within(manageRow("music")).getByRole("button", { name: tr["settings.profiles.rename"] }));
    const input = within(manageRow("music")).getByRole("textbox", { name: tr["settings.profiles.nameLabel"] });
    fireEvent.change(input, { target: { value: "Şarkılar" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(ipcMock.renameProfile).toHaveBeenCalledWith({ id: "music", name: "Şarkılar" }));
  });

  it("Escape in the rename field cancels the rename, not the window", () => {
    openAt("profiles");
    fireEvent.click(within(manageRow("music")).getByRole("button", { name: tr["settings.profiles.rename"] }));
    const input = within(manageRow("music")).getByRole("textbox", { name: tr["settings.profiles.nameLabel"] });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useSettingsStore.getState().open).toBe(true);
    expect(within(manageRow("music")).queryByRole("textbox")).toBeNull();
  });

  it("New profile copies the active profile", async () => {
    ipcMock.createProfile.mockResolvedValue(profile("p3", "Yeni profil"));
    openAt("profiles");
    fireEvent.click(screen.getByRole("button", { name: tr["settings.profiles.new"] }));
    await waitFor(() => expect(ipcMock.createProfile).toHaveBeenCalledWith({ name: "Yeni profil" }));
  });
});

describe("About section", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useSettingsStore.setState(initial, true);
    useMenuStore.setState({ language: "turkish" });
    useWhatsNewStore.setState({ appVersion: "1.2.3", open: false });
  });
  afterEach(() => cleanup());

  it("shows the version and opens What's new", () => {
    openAt("about");
    expect(screen.getByText("ArcFall 1.2.3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: tr["settings.about.whatsNew"] }));
    expect(useWhatsNewStore.getState().open).toBe(true);
  });

  it("credits the author and links to the project page", () => {
    openAt("about");
    expect(screen.getByText("mergenworks tarafından Türkiye'de sevgiyle yapıldı ❤️")).toBeTruthy();
    const link = screen.getByRole("link", { name: tr["settings.about.openProject"] });
    expect(link.getAttribute("href")).toBe("https://github.com/ArcFallApp/ArcFall");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("Show license shows the GPL text", () => {
    openAt("about");
    expect(screen.queryByText(/GNU GENERAL PUBLIC LICENSE/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: tr["settings.about.showLicense"] }));
    expect(screen.getByText(/GNU GENERAL PUBLIC LICENSE/)).toBeTruthy();
  });
});

describe("Decorations", () => {
  // A winter day: snow and the snowman come only then.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    // jsdom has no 2D canvas: the winter layers draw nothing (and print no warning).
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    useSettingsStore.setState(initial, true);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("draws snow and the snowman when decorations are on", () => {
    useSettingsStore.setState({ view: view() });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeTruthy();
    expect(screen.queryByTestId("snowman")).toBeTruthy();
  });

  it("draws nothing when decorations are off", () => {
    useSettingsStore.setState({ view: view({ decorations: false }) });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByTestId("snowman")).toBeNull();
  });

  it("reduce motion stops the snow but keeps the snowman", () => {
    useSettingsStore.setState({ view: view({ reduceMotion: true }) });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByTestId("snowman")).toBeTruthy();
  });

  it("hides the snowman while the profile menu is open, so it does not cover the menu's + button", () => {
    useSettingsStore.setState({ view: view() });
    render(<Decorations hideSnowman />);
    expect(screen.queryByTestId("snowfall")).toBeTruthy();
    expect(screen.queryByTestId("snowman")).toBeNull();
  });

  it("draws nothing before the settings are loaded", () => {
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
  });
});
