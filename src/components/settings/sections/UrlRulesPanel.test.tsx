// @vitest-environment jsdom
// Settings > Profiles > Smart Mode rules, with the Rust side (ipc) mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Profile, SettingsView, UrlRule } from "../../../lib/ipc/types";

const ipcMock = vi.hoisted(() => ({
  getSettings: vi.fn(),
  addUrlRule: vi.fn(),
  updateUrlRule: vi.fn(),
  removeUrlRule: vi.fn(),
  moveUrlRule: vi.fn(),
  addMusicPreset: vi.fn(),
  matchUrlRule: vi.fn()
}));
vi.mock("../../../lib/ipc", () => ({ ipc: ipcMock }));

import { UrlRulesPanel } from "./UrlRulesPanel";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import { useMenuStore } from "../../../store/useMenu";
import { translations } from "../../../i18n/translations";
import type { Level } from "../../../features/settings/settingsModel";

const tr = translations.turkish;
const t = (k: string) => tr[k] ?? k;
const rich = (k: string, o?: { values?: Record<string, string | number> }) =>
  (tr[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(o?.values?.[n] ?? `{${n}}`));

const profile = (id: string, name: string) => ({ id, name, settings: {} }) as unknown as Profile;
const rule = (id: string, pattern: string, over: Partial<UrlRule> = {}): UrlRule => ({
  id,
  label: "",
  pattern,
  kind: "contains",
  profileId: "music",
  enabled: true,
  ...over
});
const setView = (urlRules: UrlRule[]) =>
  act(() =>
    useSettingsStore.setState({
      view: {
        activeProfileId: "default",
        profiles: [profile("default", "Default"), profile("music", "Müzik")],
        app: { smartMode: true },
        urlRules
      } as unknown as SettingsView
    })
  );
const show = (level: Level = 2) => render(<UrlRulesPanel t={t} rich={rich} level={level} />);

describe("UrlRulesPanel", () => {
  beforeEach(() => {
    Object.values(ipcMock).forEach(fn => fn.mockReset());
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => cleanup());

  it("lists the rules: name or pattern, regex tag, profile", () => {
    setView([rule("r1", "soundcloud.com", { label: "SoundCloud" }), rule("r2", "^https://x\\.com", { kind: "regex" })]);
    show();
    expect(screen.getByText("SoundCloud")).toBeTruthy();
    expect(screen.getByText("soundcloud.com")).toBeTruthy();
    expect(screen.getAllByText("^https://x\\.com").length).toBeGreaterThan(0);
    expect(screen.getByText("regex")).toBeTruthy();
    expect((screen.getByTestId("rule-profile-r1") as HTMLSelectElement).value).toBe("music");
  });

  it("below Expert a regex rule's label can be edited but its pattern cannot", async () => {
    setView([rule("r2", "^x", { kind: "regex" })]);
    ipcMock.updateUrlRule.mockResolvedValue(rule("r2", "^x", { kind: "regex", label: "Tracks" }));
    const { unmount } = show(2);
    expect((screen.getByTestId("rule-edit-r2") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("rule-edit-r2"));
    const pattern = screen.getByLabelText(tr["settings.rules.pattern"]) as HTMLInputElement;
    expect(pattern.readOnly).toBe(true);
    expect(pattern.getAttribute("title")).toBe(tr["settings.rules.regexLocked"]);
    const label = screen.getByLabelText(tr["settings.rules.label"]);
    fireEvent.change(label, { target: { value: "Tracks" } });
    fireEvent.keyDown(label, { key: "Enter" });
    // Only the label is sent: the pattern is not this level's to change.
    await waitFor(() => expect(ipcMock.updateUrlRule).toHaveBeenCalledWith({ id: "r2", patch: { label: "Tracks" } }));
    unmount();
    show(3);
    fireEvent.click(screen.getByTestId("rule-edit-r2"));
    expect((screen.getByLabelText(tr["settings.rules.pattern"]) as HTMLInputElement).readOnly).toBe(false);
  });

  it("editing saves on Enter and drops on Escape", async () => {
    setView([rule("r1", "a.com")]);
    ipcMock.updateUrlRule.mockResolvedValue(rule("r1", "b.com"));
    show();
    fireEvent.click(screen.getByTestId("rule-edit-r1"));
    const pattern = screen.getByLabelText(tr["settings.rules.pattern"]);
    fireEvent.change(pattern, { target: { value: "b.com" } });
    fireEvent.keyDown(pattern, { key: "Enter" });
    await waitFor(() => expect(ipcMock.updateUrlRule).toHaveBeenCalledWith({ id: "r1", patch: { label: "", pattern: "b.com" } }));
    fireEvent.click(screen.getByTestId("rule-edit-r1"));
    fireEvent.keyDown(screen.getByLabelText(tr["settings.rules.pattern"]), { key: "Escape" });
    expect(screen.queryByLabelText(tr["settings.rules.pattern"])).toBeNull();
    expect(ipcMock.updateUrlRule).toHaveBeenCalledTimes(1);
  });

  it("switch, move, delete and profile change call the store", async () => {
    setView([rule("r1", "a.com"), rule("r2", "b.com")]);
    ipcMock.updateUrlRule.mockImplementation(async ({ id, patch }: { id: string; patch: Partial<UrlRule> }) =>
      rule(id, id === "r1" ? "a.com" : "b.com", patch)
    );
    ipcMock.moveUrlRule.mockResolvedValue({ urlRules: [rule("r2", "b.com"), rule("r1", "a.com")] });
    ipcMock.removeUrlRule.mockResolvedValue({ urlRules: [rule("r2", "b.com")] });
    show();
    fireEvent.click(screen.getByTestId("rule-enabled-r1"));
    await waitFor(() => expect(ipcMock.updateUrlRule).toHaveBeenCalledWith({ id: "r1", patch: { enabled: false } }));
    fireEvent.click(screen.getByTestId("rule-up-r2"));
    await waitFor(() => expect(ipcMock.moveUrlRule).toHaveBeenCalledWith({ id: "r2", up: true }));
    fireEvent.change(screen.getByTestId("rule-profile-r2"), { target: { value: "default" } });
    await waitFor(() => expect(ipcMock.updateUrlRule).toHaveBeenCalledWith({ id: "r2", patch: { profileId: "default" } }));
    fireEvent.click(screen.getByTestId("rule-delete-r1"));
    fireEvent.click(screen.getByTestId("rule-delete-yes-r1"));
    await waitFor(() => expect(ipcMock.removeUrlRule).toHaveBeenCalledWith({ id: "r1" }));
  });

  it("delete asks inline first: Cancel keeps the rule, Yes removes it", async () => {
    setView([rule("r1", "a.com")]);
    ipcMock.removeUrlRule.mockResolvedValue({ urlRules: [] });
    show();
    fireEvent.click(screen.getByTestId("rule-delete-r1"));
    expect(ipcMock.removeUrlRule).not.toHaveBeenCalled();
    expect(screen.getByTestId("rule-row-r1").textContent).toContain(tr["settings.rules.deleteConfirm"].replace("{name}", "a.com"));
    fireEvent.click(screen.getByRole("button", { name: tr["settings.rules.cancel"] }));
    expect(screen.queryByTestId("rule-delete-yes-r1")).toBeNull();
    expect(ipcMock.removeUrlRule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("rule-delete-r1"));
    fireEvent.click(screen.getByTestId("rule-delete-yes-r1"));
    await waitFor(() => expect(ipcMock.removeUrlRule).toHaveBeenCalledWith({ id: "r1" }));
  });

  it("a rule whose profile is gone shows 'Profil yok'", () => {
    setView([rule("r1", "a.com", { profileId: "deleted" })]);
    show();
    const select = screen.getByTestId("rule-profile-r1") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.selectedOptions[0].textContent).toBe(tr["settings.rules.noProfile"]);
  });

  it("adds a rule with the active profile by default; regex only at Expert", async () => {
    setView([]);
    ipcMock.addUrlRule.mockResolvedValue(rule("r9", "vimeo.com", { profileId: "default" }));
    const { unmount } = show(2);
    expect(screen.queryByLabelText(tr["settings.rules.add.regex"])).toBeNull();
    fireEvent.change(screen.getByLabelText(tr["settings.rules.add.pattern"]), { target: { value: "vimeo.com" } });
    fireEvent.click(screen.getByRole("button", { name: tr["settings.rules.add.button"] }));
    await waitFor(() =>
      expect(ipcMock.addUrlRule).toHaveBeenCalledWith({ label: "", pattern: "vimeo.com", kind: "contains", profileId: "default" })
    );
    unmount();
    show(3);
    expect(screen.getByLabelText(tr["settings.rules.add.regex"])).toBeTruthy();
  });

  it("the preset card shows only while the list is empty; a link otherwise", async () => {
    setView([]);
    ipcMock.addMusicPreset.mockResolvedValue({ urlRules: [] });
    ipcMock.getSettings.mockRejectedValue(new Error("x"));
    const { unmount } = show();
    expect(screen.getByText(tr["settings.rules.preset.title"])).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: tr["settings.rules.preset.add"] }));
    await waitFor(() => expect(ipcMock.addMusicPreset).toHaveBeenCalledWith({ profileName: "Müzik" }));
    unmount();
    setView([rule("r1", "a.com")]);
    show();
    expect(screen.queryByText(tr["settings.rules.preset.title"])).toBeNull();
    expect(screen.getByRole("button", { name: tr["settings.rules.preset.link"] })).toBeTruthy();
  });

  it("the preset link hides once every music site has a rule with a live profile", () => {
    const sites = ["music.youtube.com", "SoundCloud.com", "bandcamp.com"];
    setView(sites.map((s, i) => rule(`r${i}`, s)));
    const { unmount } = show();
    expect(screen.queryByRole("button", { name: tr["settings.rules.preset.link"] })).toBeNull();
    unmount();
    setView(sites.map((s, i) => rule(`r${i}`, s, i === 1 ? { profileId: "deleted" } : {})));
    show();
    expect(screen.getByRole("button", { name: tr["settings.rules.preset.link"] })).toBeTruthy();
  });

  it("a rule named after its own pattern shows the pattern once", () => {
    setView([rule("r1", "soundcloud.com", { label: "soundcloud.com" })]);
    show();
    expect(screen.getByTestId("rule-row-r1").textContent?.split("soundcloud.com").length).toBe(2);
  });

  it("the test field says which rule a link would use, even with Smart Mode off", async () => {
    setView([rule("r1", "soundcloud.com")]);
    ipcMock.matchUrlRule.mockImplementation(async ({ url }: { url: string }) =>
      url.includes("soundcloud")
        ? { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "music", profileName: "Müzik" }
        : null
    );
    show();
    const field = screen.getByLabelText(tr["settings.rules.test.label"]);
    fireEvent.change(field, { target: { value: "https://soundcloud.com/a" } });
    await waitFor(() => expect(screen.getByText(rich("settings.rules.test.hit", { values: { label: "soundcloud.com", profile: "Müzik" } }))).toBeTruthy());
    expect(ipcMock.matchUrlRule).toHaveBeenCalledWith({ url: "https://soundcloud.com/a", ignoreSwitch: true });
    fireEvent.change(field, { target: { value: "https://example.com" } });
    await waitFor(() => expect(screen.getByText(tr["settings.rules.test.miss"])).toBeTruthy());
  });
  it("Enter twice before the first add answers sends one add", async () => {
    setView([]);
    let answer!: (r: UrlRule) => void;
    ipcMock.addUrlRule.mockImplementation(() => new Promise<UrlRule>(resolve => (answer = resolve)));
    show(2);
    const field = screen.getByLabelText(tr["settings.rules.add.pattern"]);
    fireEvent.change(field, { target: { value: "vimeo.com" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: tr["settings.rules.add.button"] }));
    await act(async () => answer(rule("r9", "vimeo.com", { profileId: "default" })));
    expect(ipcMock.addUrlRule).toHaveBeenCalledTimes(1);
  });

  it("the test field hides the previous link's answer while the new one is asked", async () => {
    setView([rule("r1", "soundcloud.com")]);
    ipcMock.matchUrlRule.mockImplementation(async ({ url }: { url: string }) =>
      url.includes("soundcloud")
        ? { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "music", profileName: "Müzik" }
        : null
    );
    show();
    const field = screen.getByLabelText(tr["settings.rules.test.label"]);
    fireEvent.change(field, { target: { value: "https://soundcloud.com/a" } });
    const hit = rich("settings.rules.test.hit", { values: { label: "soundcloud.com", profile: "Müzik" } });
    await waitFor(() => expect(screen.getByText(hit)).toBeTruthy());
    fireEvent.change(field, { target: { value: "https://example.com" } });
    expect(screen.queryByText(hit)).toBeNull();
    await waitFor(() => expect(screen.getByText(tr["settings.rules.test.miss"])).toBeTruthy());
  });
});
