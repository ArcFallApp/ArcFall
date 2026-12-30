// @vitest-environment jsdom
// The file-name box's ready-made presets: a menu beside `</>`; a preset replaces the pills, after a
// confirmation when the list is the user's own or a hand-written template is saved.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FileNameEditor } from "./FileNameEditor";
import type { NamingSettings } from "../../features/fileName/exampleName";
import { PRESETS } from "../../features/fileName/presets";
import type { Section } from "../../lib/ipc/types";
import { translations } from "../../i18n/translations";
import { useMenuStore } from "../../store/useMenu";

const ipcMock = vi.hoisted(() => ({
  profileOutputTemplate: vi.fn(async () => "%(title)s.%(ext)s"),
  fileNameCheck: vi.fn(async (_: unknown): Promise<string | null> => null),
  customTemplatePreview: vi.fn(async ({ text }: { text: string }) => ({ example: text, error: null, normalized: text }))
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const en = translations.english;
const preset = (key: string) => PRESETS.find(p => p.key === key)!.fileName;
const OWN: Section[] = [{ kind: "field", field: "id" }];

const setup = (fileName: Section[], customTemplate: string | null = null, expert = false) => {
  const onChange = vi.fn();
  const settings: NamingSettings = { fileName, customTemplate, audioOnly: false, audioFormat: "mp3", remuxVideo: "none", recodeVideo: "none" };
  render(<FileNameEditor settings={settings} profileId="p1" onChange={onChange} expert={expert} />);
  return { onChange };
};
const trigger = () => screen.getByRole("button", { name: en["fileName.presets"] });
const menu = () => screen.getByRole("menu");
const item = (key: string) => within(menu()).getByRole("menuitemradio", { name: new RegExp(`^${en[`fileName.preset.${key}`].replace(/[[\]]/g, "\\$&")}`) });

afterEach(() => {
  cleanup();
  useMenuStore.setState({ language: "english" });
});

describe("preset menu", () => {
  it("is closed until its button is pressed, then lists the five presets with their example names", () => {
    setup(preset("simple"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const items = within(menu()).getAllByRole("menuitemradio");
    expect(items).toHaveLength(6);
    expect(items[2].textContent).toContain(en["fileName.preset.byChannel"]);
    expect(items[2].textContent).toMatch(/Rick Astley[\\/]2009-10-25 - Never Gonna Give You Up\.mp4/);
    expect(items[4].textContent).toMatch(/Rick Astley[\\/]Whenever You Need Somebody[\\/]01 - Never Gonna Give You Up\.mp4/);
  });

  it("shows the Series preset with what it falls back to", () => {
    setup(preset("series"));
    fireEvent.click(trigger());
    const items = within(menu()).getAllByRole("menuitemradio");
    expect(items[5].textContent).toContain(en["fileName.preset.series"]);
    expect(items[5].textContent).toContain(en["fileName.presetNote.series"]);
    expect(items[5].textContent).toMatch(/Hits[\\/]Season 01[\\/]S01E01 - Never Gonna Give You Up\.mp4/);
    expect(item("series").getAttribute("aria-checked")).toBe("true");
  });

  it("writes the Series preset's season in the interface's language", () => {
    useMenuStore.setState({ language: "turkish" });
    const { onChange } = setup(OWN);
    fireEvent.click(screen.getByRole("button", { name: translations.turkish["fileName.presets"] }));
    const items = within(menu()).getAllByRole("menuitemradio");
    expect(items[5].textContent).toMatch(/Hits[\\/]Sezon 01[\\/]S01E01/);
    fireEvent.click(items[5]);
    fireEvent.click(within(menu()).getByRole("button", { name: translations.turkish["fileName.presetReplaceYes"] }));
    expect(onChange.mock.calls[0][0].fileName).toContainEqual({ kind: "text", text: "Sezon " });
  });

  it("marks the preset the list is", () => {
    setup(preset("playlist"));
    fireEvent.click(trigger());
    expect(item("playlist").getAttribute("aria-checked")).toBe("true");
    expect(item("simple").getAttribute("aria-checked")).toBe("false");
  });

  it("replaces a preset list at once and closes", () => {
    const { onChange } = setup(preset("simple"));
    fireEvent.click(trigger());
    fireEvent.click(item("music"));
    expect(onChange).toHaveBeenCalledWith({ fileName: preset("music") });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("asks first when the list is the user's own; Cancel keeps it", () => {
    const { onChange } = setup(OWN);
    fireEvent.click(trigger());
    fireEvent.click(item("titleId"));
    expect(onChange).not.toHaveBeenCalled();
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(en["fileName.presetReplaceConfirm"]);
    fireEvent.click(within(menu()).getByRole("button", { name: en["fileName.cancel"] }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("replaces the user's own list after the confirmation", () => {
    const { onChange } = setup(OWN);
    fireEvent.click(trigger());
    fireEvent.click(item("titleId"));
    fireEvent.click(within(menu()).getByRole("button", { name: en["fileName.presetReplaceYes"] }));
    expect(onChange).toHaveBeenCalledWith({ fileName: preset("titleId") });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("with a saved hand-written template, warns as Back to pills does and deletes it in the same save", () => {
    const { onChange } = setup(preset("simple"), "%(id)s", true);
    fireEvent.click(trigger());
    fireEvent.click(item("byChannel"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain(en["fileName.backToPillsConfirm"]);
    fireEvent.click(within(menu()).getByRole("button", { name: en["fileName.backToPillsYes"] }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ fileName: preset("byChannel"), customTemplate: null });
  });

  it("is driven by the keyboard: arrows move, Enter picks, Escape closes back on the button", () => {
    const { onChange } = setup(preset("simple"));
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    const items = within(menu()).getAllByRole("menuitemradio");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(items[items.length - 1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: "End" });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(items[items.length - 1], { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes on a click outside", () => {
    setup(preset("simple"));
    fireEvent.click(trigger());
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
  it("takes Escape even when focus left it (a click on its note), so the window around stays open", () => {
    setup(preset("simple"));
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    fireEvent.click(trigger());
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", outer);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });
  it("drops an open question when the profile changes under it", () => {
    const settings: NamingSettings = { fileName: OWN, customTemplate: null, audioOnly: false, audioFormat: "mp3", remuxVideo: "none", recodeVideo: "none" };
    const { rerender } = render(<FileNameEditor settings={settings} profileId="p1" onChange={vi.fn()} expert={false} />);
    fireEvent.click(trigger());
    fireEvent.click(item("music"));
    expect(screen.getByRole("button", { name: en["fileName.presetReplaceYes"] })).toBeTruthy();
    rerender(<FileNameEditor settings={settings} profileId="p2" onChange={vi.fn()} expert={false} />);
    expect(screen.queryByRole("button", { name: en["fileName.presetReplaceYes"] })).toBeNull();
  });
});
