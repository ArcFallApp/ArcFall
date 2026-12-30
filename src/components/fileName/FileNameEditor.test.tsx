// @vitest-environment jsdom
// The shared file-name editor (settings > File name and the folder window): the box, the
// type-aware bubbles, the raw template view and the example name.
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FileNameEditor } from "./FileNameEditor";
import type { NamingSettings } from "../../features/fileName/exampleName";
import { FIELDS } from "../../features/fileName/fields";
import { sepKeySchema, type Mods, type Section, type SepKey } from "../../lib/ipc/types";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const ipcMock = vi.hoisted(() => ({
  profileOutputTemplate: vi.fn(async () => "%(title)s.%(ext)s"),
  fileNameCheck: vi.fn(async (_: unknown): Promise<string | null> => null)
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const en = translations.english;

const f = (field: string, mods?: Mods): Section => (mods ? { kind: "field", field, mods } : { kind: "field", field });
const s = (sep: SepKey): Section => ({ kind: "sep", sep });

const naming = (fileName: Section[]): NamingSettings => ({
  fileName,
  audioOnly: false,
  audioFormat: "mp3",
  remuxVideo: "none",
  recodeVideo: "none"
});

const setup = (fileName: Section[]) => {
  const onChange = vi.fn();
  const view = render(<FileNameEditor settings={naming(fileName)} profileId="p1" onChange={onChange} />);
  return { onChange, view };
};

/** Opens the bubble of the pill at `i`. */
const open = (i: number) => {
  const pill = screen.getByTestId(`file-name-pill-${i}`);
  fireEvent.click(within(pill).getAllByRole("button")[0]);
  return screen.getByRole("dialog");
};

/** Unfolds a bubble's fallback options (folded unless one is set) and gives the bubble back. */
const unfold = (bubble: HTMLElement) => {
  fireEvent.click(within(bubble).getByRole("button", { name: en["fileName.bubble.fallback"] }));
  return bubble;
};

const lastFileName = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls.at(-1)?.[0].fileName;

describe("FileNameEditor", () => {
  beforeEach(() => {
    useMenuStore.setState({ language: "english" });
    ipcMock.profileOutputTemplate.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('date bubble lists the nine formats as "YYYY-MM-DD (2009-10-25)"', () => {
    const { onChange } = setup([f("upload_date", { dateFormat: "ymd-dash" })]);
    const bubble = open(0);
    const select = within(bubble).getByLabelText(en["fileName.bubble.dateFormat"]) as HTMLSelectElement;
    const labels = [...select.options].map(o => o.textContent);
    expect(labels).toHaveLength(9);
    expect(labels[0]).toBe("YYYY-MM-DD (2009-10-25)");
    expect(labels).toContain("Month DD, YYYY (October 25, 2009)");
    expect(select.value).toBe("ymd-dash");
    fireEvent.change(select, { target: { value: "ymd" } });
    expect(lastFileName(onChange)).toEqual([f("upload_date", { dateFormat: "ymd" })]);
  });

  it("numeric bubble sets padding 0..10", () => {
    const { onChange, view } = setup([f("title"), f("view_count")]);
    const input = within(open(1)).getByLabelText(en["fileName.bubble.padding"]) as HTMLInputElement;
    expect(input.min).toBe("0");
    expect(input.max).toBe("10");
    expect(input.value).toBe("0");
    fireEvent.change(input, { target: { value: "3" } });
    expect(lastFileName(onChange)).toEqual([f("title"), f("view_count", { padding: 3 })]);
    view.rerender(<FileNameEditor settings={naming([f("title"), f("view_count", { padding: 3 })])} profileId="p1" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(en["fileName.bubble.padding"]), { target: { value: "0" } });
    expect(lastFileName(onChange)).toEqual([f("title"), f("view_count")]);
    // Past the range: clamped.
    fireEvent.change(screen.getByLabelText(en["fileName.bubble.padding"]), { target: { value: "25" } });
    expect(lastFileName(onChange)).toEqual([f("title"), f("view_count", { padding: 10 })]);
  });

  it("a cleared number box stays empty while typing and means none when left", () => {
    const { onChange, view } = setup([f("title", { maxLength: 80 })]);
    const max = within(open(0)).getByLabelText(en["fileName.bubble.maxLength"]) as HTMLInputElement;
    const calls = onChange.mock.calls.length;
    fireEvent.change(max, { target: { value: "" } });
    expect(max.value).toBe("");
    expect(onChange.mock.calls.length).toBe(calls);
    fireEvent.blur(max);
    expect(lastFileName(onChange)).toEqual([f("title")]);
    view.rerender(<FileNameEditor settings={naming([f("title")])} profileId="p1" onChange={onChange} />);
    expect((screen.getByLabelText(en["fileName.bubble.maxLength"]) as HTMLInputElement).value).toBe("0");
  });

  it("text bubble: max length 0..500, sanitize shows ascii", () => {
    const { onChange, view } = setup([f("title")]);
    const bubble = open(0);
    const max = within(bubble).getByLabelText(en["fileName.bubble.maxLength"]) as HTMLInputElement;
    expect(max.min).toBe("0");
    expect(max.max).toBe("500");
    fireEvent.change(max, { target: { value: "80" } });
    expect(lastFileName(onChange)).toEqual([f("title", { maxLength: 80 })]);
    expect(within(bubble).queryByRole("switch", { name: en["fileName.bubble.ascii"] })).toBeNull();
    fireEvent.click(within(bubble).getByRole("switch", { name: en["fileName.bubble.sanitize"] }));
    expect(lastFileName(onChange)).toEqual([f("title", { sanitize: true })]);
    view.rerender(<FileNameEditor settings={naming([f("title", { sanitize: true })])} profileId="p1" onChange={onChange} />);
    fireEvent.click(screen.getByRole("switch", { name: en["fileName.bubble.ascii"] }));
    expect(lastFileName(onChange)).toEqual([f("title", { sanitize: true, asciiOnly: true })]);
  });

  it("every field has use-as-folder, disabled with a hint when five levels are used", () => {
    for (const def of FIELDS) {
      const { view } = setup([f(def.key)]);
      const sw = within(open(0)).queryByRole("switch", { name: en["fileName.bubble.folder"] });
      // A list is never a folder (yt-dlp's --replace-in-metadata leaves lists alone).
      if (def.type === "list") expect(sw, def.key).toBeNull();
      else expect(sw, def.key).not.toBeNull();
      view.unmount();
    }
    const five = ["uploader", "upload_date", "id", "extractor", "playlist_title"].map(k => f(k, { folder: true }));
    const { onChange } = setup([...five, f("title")]);
    const bubble = open(5);
    const sw = within(bubble).getByRole("switch", { name: en["fileName.bubble.folder"] }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(within(bubble).getByText(en["fileName.bubble.folderFull"])).toBeTruthy();
    // A folder already in use can still be turned off.
    fireEvent.click(screen.getAllByRole("button", { name: en["fileName.bubble.close"] })[0]);
    const first = within(open(0)).getByRole("switch", { name: en["fileName.bubble.folder"] }) as HTMLButtonElement;
    expect(first.disabled).toBe(false);
    fireEvent.click(first);
    expect(lastFileName(onChange)[0]).toEqual(f("uploader"));
    // One bubble per field: slow under the whole suite's load.
  }, 30_000);

  it("slashes count toward the five folder levels", () => {
    const list = [f("uploader", { folder: true }), f("id", { folder: true }), f("extractor"), s("slash"), f("upload_date"), s("slash"), f("playlist_title"), s("slash"), f("title")];
    setup(list);
    const sw = within(open(8)).getByRole("switch", { name: en["fileName.bubble.folder"] }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
  });

  it("a bubble whose section went away does not come back on another one", () => {
    const { onChange, view } = setup([f("uploader"), s("slash"), f("title")]);
    open(2);
    // Rust drops the slash once title became a folder... (here: the list simply changes).
    view.rerender(<FileNameEditor settings={naming([f("uploader"), f("title", { folder: true })])} profileId="p1" onChange={onChange} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<FileNameEditor settings={naming([f("uploader"), f("title", { folder: true }), f("id")])} profileId="p1" onChange={onChange} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The same field back in the same place stays closed too.
    view.rerender(<FileNameEditor settings={naming([f("uploader"), s("slash"), f("title")])} profileId="p1" onChange={onChange} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a separator bubble stays open when its preset changes", () => {
    const { onChange, view } = setup([f("title"), s("dash"), f("id")]);
    open(1);
    view.rerender(<FileNameEditor settings={naming([f("title"), s("underscore"), f("id")])} profileId="p1" onChange={onChange} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("another profile closes the bubble", () => {
    const { onChange, view } = setup([f("title")]);
    open(0);
    view.rerender(<FileNameEditor settings={naming([f("title")])} profileId="p2" onChange={onChange} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a bubble near the right edge opens toward the left", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 800, right: 860, top: 500, bottom: 522, width: 60, height: 22, x: 800, y: 500, toJSON: () => ({})
    } as DOMRect);
    setup([f("title")]);
    expect(open(0).className).toContain("right-0");
  });

  it("a bubble taller than the room on both sides opens on the roomier side and scrolls inside", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 100, right: 160, top: 437, bottom: 459, width: 60, height: 22, x: 100, y: 437, toJSON: () => ({})
    } as DOMRect);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
    setup([f("title")]);
    const bubble = open(0);
    expect(bubble.className).toContain("bottom-full");
    expect(bubble.style.overflowY).toBe("auto");
    expect(bubble.style.maxHeight).toBe(`${437 - 8 - 8}px`);
  });

  it("a bubble that opens above stops under the app's sticky top bar", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const bar = document.createElement("header");
    bar.style.position = "sticky";
    document.body.prepend(bar);
    // The app's body scrolls (overflow-y: scroll): it is the window, not a box that clips.
    document.body.style.overflowY = "scroll";
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const r = this === bar ? { top: 0, bottom: 44 } : { top: 437, bottom: 459 };
      return { left: 100, right: 160, width: 60, height: 22, x: 100, y: r.top, ...r, toJSON: () => ({}) } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
    try {
      setup([f("title")]);
      const bubble = open(0);
      expect(bubble.className).toContain("bottom-full");
      expect(bubble.style.maxHeight).toBe(`${437 - 44 - 8 - 8}px`);
    } finally {
      bar.remove();
      document.body.style.overflowY = "";
    }
  });

  it("a bubble with room below opens below and is capped by the window's bottom", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 100, right: 160, top: 100, bottom: 122, width: 60, height: 22, x: 100, y: 100, toJSON: () => ({})
    } as DOMRect);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    setup([f("title")]);
    const bubble = open(0);
    expect(bubble.className).toContain("top-full");
    expect(bubble.style.maxHeight).toBe(`${800 - 122 - 8 - 8}px`);
  });

  it("a bubble that fits only without its gaps above opens below when it fits there", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    // 270 above the pill: 254 after the two gaps, under the bubble's 260; 800 - 322 - 16 below.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 100, right: 160, top: 270, bottom: 292, width: 60, height: 22, x: 100, y: 270, toJSON: () => ({})
    } as DOMRect);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
    setup([f("title")]);
    const bubble = open(0);
    expect(bubble.className).toContain("top-full");
    expect(bubble.style.maxHeight).toBe("");
  });

  it("a bubble measured again when its fallback options unfold keeps its side and scrolls inside", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 100, right: 160, top: 437, bottom: 459, width: 60, height: 22, x: 100, y: 437, toJSON: () => ({})
    } as DOMRect);
    // Folded it fits above the pill; unfolded it is taller than the room there.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.querySelector("[role=group] [id]") ? 500 : 200;
    });
    setup([f("title")]);
    const bubble = open(0);
    expect(bubble.className).toContain("bottom-full");
    expect(bubble.style.maxHeight).toBe("");
    unfold(bubble);
    expect(bubble.className).toContain("bottom-full");
    expect(bubble.style.overflowY).toBe("auto");
    expect(bubble.style.maxHeight).toBe(`${437 - 8 - 8}px`);
    // Folded again, it no longer needs to scroll.
    unfold(bubble);
    expect(bubble.style.maxHeight).toBe("");
  });

  it("separator bubble offers the nine presets", () => {
    const { onChange } = setup([f("title"), s("dash"), f("id")]);
    const bubble = open(1);
    const radios = within(bubble).getAllByRole("radio");
    expect(radios).toHaveLength(9);
    expect(radios.filter(r => r.getAttribute("aria-checked") === "true").map(r => r.getAttribute("aria-label"))).toEqual([en["fileName.sep.dash"]]);
    fireEvent.click(within(bubble).getByRole("radio", { name: en["fileName.sep.underscore"] }));
    expect(lastFileName(onChange)).toEqual([f("title"), s("underscore"), f("id")]);
  });

  const txt = (text: string): Section => ({ kind: "text", text });
  const textBox = (bubble: HTMLElement) => within(bubble).getByRole("textbox", { name: en["fileName.bubble.textLabel"] }) as HTMLInputElement;

  it("a separator bubble has a box for your own text above the presets; typing saves a text and keeps the bubble and the focus", async () => {
    const { onChange, view } = setup([f("title"), s("dash"), f("season_number")]);
    const bubble = open(1);
    const box = textBox(bubble);
    expect(box.compareDocumentPosition(within(bubble).getByRole("radiogroup")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box.maxLength).toBe(40);
    box.focus();
    fireEvent.change(box, { target: { value: "Sezon " } });
    expect(onChange).not.toHaveBeenCalled();
    const want = [f("title"), txt("Sezon "), f("season_number")];
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ fileName: want }));
    expect(ipcMock.fileNameCheck).toHaveBeenCalledWith({ fileName: want });
    view.rerender(<FileNameEditor settings={naming(want)} profileId="p1" onChange={onChange} />);
    expect(screen.getByRole("dialog")).toBe(bubble);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("Sezon ");
  });

  it("a text shows no preset as picked, the first is the tab stop, and a preset makes it a separator again", () => {
    const { onChange } = setup([f("title"), txt("S"), f("season_number")]);
    const bubble = open(1);
    expect(textBox(bubble).value).toBe("S");
    const radios = within(bubble).getAllByRole("radio");
    expect(radios.filter(r => r.getAttribute("aria-checked") === "true")).toHaveLength(0);
    expect(radios.map(r => r.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1, -1, -1]);
    fireEvent.click(within(bubble).getByRole("radio", { name: en["fileName.sep.underscore"] }));
    expect(lastFileName(onChange)).toEqual([f("title"), s("underscore"), f("season_number")]);
  });

  it("a preset picked while a typed text is being checked wins over the text", async () => {
    let answer: (r: string | null) => void = () => undefined;
    ipcMock.fileNameCheck.mockImplementationOnce(() => new Promise(r => (answer = r)));
    const { onChange, view } = setup([f("title"), s("dash"), f("season_number")]);
    const bubble = open(1);
    const box = textBox(bubble);
    fireEvent.change(box, { target: { value: "Sezon " } });
    // Pressing a preset leaves the box first (its text goes to the check), then picks the preset.
    fireEvent.blur(box);
    fireEvent.click(within(bubble).getByRole("radio", { name: en["fileName.sep.dash"] }));
    const picked = [f("title"), s("dash"), f("season_number")];
    view.rerender(<FileNameEditor settings={naming(picked)} profileId="p1" onChange={onChange} />);
    answer(null);
    await new Promise(r => setTimeout(r, 0));
    expect(onChange).not.toHaveBeenCalledWith({ fileName: [f("title"), txt("Sezon "), f("season_number")] });
    expect(textBox(bubble).value).toBe("");
  });

  it("on a text the arrows only move the focus; the text stays until a preset is pressed", () => {
    const { onChange } = setup([f("title"), txt("Sezon "), f("season_number")]);
    const bubble = open(1);
    const radios = within(bubble).getAllByRole("radio");
    radios[0].focus();
    fireEvent.keyDown(radios[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(radios[1]);
    fireEvent.keyDown(radios[1], { key: "End" });
    expect(document.activeElement).toBe(radios.at(-1));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an emptied text box saves nothing", async () => {
    const { onChange } = setup([f("title"), txt("S"), f("season_number")]);
    const box = textBox(open(1));
    fireEvent.change(box, { target: { value: "  " } });
    fireEvent.blur(box);
    await new Promise(r => setTimeout(r, 500));
    expect(onChange).not.toHaveBeenCalled();
    expect(ipcMock.fileNameCheck).not.toHaveBeenCalledWith({ fileName: [f("title"), txt("  "), f("season_number")] });
  });

  it("a text Rust refuses is not saved and its reason shows under the box", async () => {
    ipcMock.fileNameCheck.mockResolvedValueOnce("sepTextTooLong");
    const { onChange } = setup([f("title"), s("dash"), f("season_number")]);
    const box = textBox(open(1));
    fireEvent.change(box, { target: { value: "x" } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.getByText(en["fileName.customError.sepTextTooLong"])).toBeTruthy());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("the text box says which field it goes with, or that it is always written", () => {
    setup([f("title"), s("dash"), f("season_number")]);
    expect(within(open(1)).getByText(en["fileName.bubble.textBound"].replace("{field}", en["fileName.field.season_number"]))).toBeTruthy();
    cleanup();
    setup([f("season_number"), s("dash"), f("title")]);
    expect(within(open(1)).getByText(en["fileName.bubble.textAlways"])).toBeTruthy();
    cleanup();
    setup([f("title"), s("dash")]);
    expect(within(open(1)).getByText(en["fileName.bubble.textAlways"])).toBeTruthy();
  });

  it("a text's pill shows the text itself", () => {
    setup([f("title"), txt("Sezon "), f("season_number")]);
    const button = within(screen.getByTestId("file-name-pill-1")).getAllByRole("button")[0];
    expect(button.textContent).toBe("Sezon ");
    expect(button.getAttribute("aria-label")).toBe(`${en["fileName.sep.text"]} Sezon `);
    expect(button.className).toContain("whitespace-pre");
  });

  it("the separator presets are one tab stop; the arrows pick the next one and keep the focus", () => {
    const opts = sepKeySchema.options;
    const { onChange, view } = setup([f("title"), s("dash"), f("id")]);
    const bubble = open(1);
    const radio = (sep: SepKey) => within(bubble).getByRole("radio", { name: en[`fileName.sep.${sep}`] });
    expect(opts.filter(o => radio(o).tabIndex === 0)).toEqual(["dash"]);
    radio("dash").focus();
    fireEvent.keyDown(radio("dash"), { key: "ArrowRight" });
    expect(lastFileName(onChange)).toEqual([f("title"), s(opts[1]), f("id")]);
    expect(document.activeElement).toBe(radio(opts[1]));
    // Rust's answer comes back: the same bubble, the focus where it was.
    view.rerender(<FileNameEditor settings={naming([f("title"), s(opts[1]), f("id")])} profileId="p1" onChange={onChange} />);
    expect(screen.getByRole("dialog")).toBe(bubble);
    expect(document.activeElement).toBe(radio(opts[1]));
    expect(radio(opts[1]).tabIndex).toBe(0);
    fireEvent.keyDown(radio(opts[1]), { key: "ArrowUp" });
    expect(lastFileName(onChange)).toEqual([f("title"), s("dash"), f("id")]);
    // From the first, back wraps to the last; Home goes to the first.
    fireEvent.keyDown(radio("dash"), { key: "ArrowLeft" });
    expect(lastFileName(onChange)).toEqual([f("title"), s(opts[opts.length - 1]), f("id")]);
    expect(document.activeElement).toBe(radio(opts[opts.length - 1]));
    fireEvent.keyDown(radio(opts[opts.length - 1]), { key: "Home" });
    expect(lastFileName(onChange)).toEqual([f("title"), s("dash"), f("id")]);
  });

  it("each option's control is described by its text, the folder switch by why it is off", () => {
    const desc = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;
    const { view } = setup([f("title")]);
    const bubble = open(0);
    expect(desc(within(bubble).getByLabelText(en["fileName.bubble.maxLength"]))).toBe(en["fileName.bubble.maxLengthDesc"]);
    expect(desc(within(bubble).getByRole("switch", { name: en["fileName.bubble.folder"] }))).toBe(en["fileName.bubble.folderDesc"]);
    view.unmount();
    const five = ["uploader", "upload_date", "id", "extractor", "playlist_title"].map(k => f(k, { folder: true }));
    setup([...five, f("title")]);
    expect(desc(within(open(5)).getByRole("switch", { name: en["fileName.bubble.folder"] }))).toBe(en["fileName.bubble.folderFull"]);
  });

  it("an open bubble takes the focus and gives it back to its pill when it closes", () => {
    setup([f("title")]);
    const pillButton = within(screen.getByTestId("file-name-pill-0")).getAllByRole("button")[0];
    pillButton.focus();
    const bubble = open(0);
    expect(document.activeElement).toBe(bubble);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pillButton);
  });

  it("boolean and quality bubbles show only use-as-folder of the type options", () => {
    for (const key of ["is_live", "quality"]) {
      const { view } = setup([f("title"), f(key)]);
      const bubble = open(1);
      expect(within(bubble).getAllByRole("switch").map(x => x.getAttribute("aria-label"))).toEqual([en["fileName.bubble.folder"]]);
      expect(within(bubble).queryByRole("spinbutton")).toBeNull();
      view.unmount();
    }
  });

  it("every field bubble has the fallback options; a separator has none", () => {
    for (const key of ["title", "upload_date", "view_count", "tags", "is_live"]) {
      const { view } = setup([f("id"), f(key)]);
      const bubble = unfold(open(1));
      const group = within(bubble).getByRole("group", { name: en["fileName.bubble.fallback"] });
      expect(within(group).getByRole("textbox", { name: en["fileName.bubble.defaultText"] })).toBeTruthy();
      view.unmount();
    }
    setup([f("id"), s("dash"), f("title")]);
    expect(within(open(1)).queryByRole("group", { name: en["fileName.bubble.fallback"] })).toBeNull();
  });

  it("the fallback options are folded until opened, and open by themselves when one is set", () => {
    const { view } = setup([f("title"), s("dash"), f("album")]);
    const bubble = open(2);
    const toggle = within(bubble).getByRole("button", { name: en["fileName.bubble.fallback"] });
    const box = () => within(bubble).queryByRole("textbox", { name: en["fileName.bubble.defaultText"] });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(box()).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")?.contains(box())).toBe(true);
    fireEvent.click(toggle);
    expect(box()).toBeNull();
    view.unmount();
    for (const mods of [{ defaultText: "Tekler" }, { altField: "artist" }]) {
      const again = setup([f("title"), s("dash"), f("album", mods)]);
      expect(within(open(2)).getByRole("button", { name: en["fileName.bubble.fallback"] }).getAttribute("aria-expanded")).toBe("true");
      again.view.unmount();
    }
  });

  it("the alternative field lists only fields of the same type", () => {
    const { onChange } = setup([f("title"), s("dash"), f("release_date")]);
    const select = within(unfold(open(2))).getByRole("combobox", { name: en["fileName.bubble.altField"] }) as HTMLSelectElement;
    const values = [...select.options].map(o => o.value);
    expect(values[0]).toBe("");
    expect(values).toContain("upload_date");
    expect(values).not.toContain("release_date");
    expect(values.every(v => v === "" || FIELDS.find(x => x.key === v)?.type === "date")).toBe(true);
    fireEvent.change(select, { target: { value: "upload_date" } });
    expect(onChange).toHaveBeenLastCalledWith({ fileName: [f("title"), s("dash"), f("release_date", { altField: "upload_date" })] });
  });

  it("a default value is checked by Rust, then saved trimmed, shortly after typing stops", async () => {
    const { onChange } = setup([f("title"), s("dash"), f("album")]);
    const box = within(unfold(open(2))).getByRole("textbox", { name: en["fileName.bubble.defaultText"] });
    fireEvent.change(box, { target: { value: " Tekler " } });
    expect(onChange).not.toHaveBeenCalled();
    const want = [f("title"), s("dash"), f("album", { defaultText: "Tekler" })];
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ fileName: want }));
    expect(ipcMock.fileNameCheck).toHaveBeenCalledWith({ fileName: want });
  });

  it("a refused default value is not saved and its reason shows under the box", async () => {
    ipcMock.fileNameCheck.mockResolvedValueOnce("badChar");
    const { onChange } = setup([f("title"), s("dash"), f("album")]);
    const box = within(unfold(open(2))).getByRole("textbox", { name: en["fileName.bubble.defaultText"] });
    fireEvent.change(box, { target: { value: "a?b" } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.getByText(en["fileName.customError.badChar"])).toBeTruthy());
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect((box as HTMLInputElement).value).toBe("a?b");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a refused text shows its reason under React's StrictMode too (the app runs in it)", async () => {
    ipcMock.fileNameCheck.mockResolvedValueOnce("badChar");
    const onChange = vi.fn();
    render(
      <StrictMode>
        <FileNameEditor settings={naming([f("title"), s("dash"), f("album")])} profileId="p1" onChange={onChange} />
      </StrictMode>
    );
    const box = within(unfold(open(2))).getByRole("textbox", { name: en["fileName.bubble.defaultText"] });
    fireEvent.change(box, { target: { value: "a?b" } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.getByText(en["fileName.customError.badChar"])).toBeTruthy());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closing the bubble saves a text typed just before", async () => {
    const { onChange } = setup([f("title"), s("dash"), f("album")]);
    const bubble = unfold(open(2));
    fireEvent.change(within(bubble).getByRole("textbox", { name: en["fileName.bubble.defaultText"] }), { target: { value: "X" } });
    fireEvent.click(within(bubble).getByRole("button", { name: en["fileName.bubble.close"] }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ fileName: [f("title"), s("dash"), f("album", { defaultText: "X" })] }));
  });

  /** The editor with its settings kept, as the app keeps them: each change shows at once. */
  const live = (start: Section[]) => {
    const onChange = vi.fn();
    function Live() {
      const [fileName, setFileName] = useState(start);
      return (
        <FileNameEditor
          settings={naming(fileName)}
          profileId="p1"
          onChange={p => {
            onChange(p);
            if ("fileName" in p) setFileName(p.fileName);
          }}
        />
      );
    }
    render(<Live />);
    return onChange;
  };

  it("a change made while a text is being checked stays when the check answers", async () => {
    let answer: (v: string | null) => void = () => undefined;
    ipcMock.fileNameCheck.mockImplementationOnce(() => new Promise(r => (answer = r)));
    const onChange = live([f("title"), s("dash"), f("album")]);
    const bubble = unfold(open(2));
    const box = within(bubble).getByRole("textbox", { name: en["fileName.bubble.defaultText"] });
    fireEvent.change(box, { target: { value: "Tekler" } });
    fireEvent.blur(box);
    fireEvent.click(within(bubble).getByRole("switch", { name: en["fileName.bubble.folder"] }));
    answer(null);
    await waitFor(() =>
      expect(lastFileName(onChange)).toEqual([f("title"), s("dash"), f("album", { folder: true, defaultText: "Tekler" })])
    );
  });

  it("going back to the list right after typing a custom date keeps the list", async () => {
    const onChange = live([f("title"), s("dash"), f("upload_date")]);
    fireEvent.click(within(open(2)).getByRole("button", { name: en["fileName.bubble.customDate"] }));
    fireEvent.change(screen.getByRole("textbox", { name: en["fileName.bubble.customDateLabel"] }), { target: { value: "%d %B" } });
    fireEvent.click(screen.getByRole("button", { name: en["fileName.bubble.presetDate"] }));
    await new Promise(r => setTimeout(r, 600));
    expect(lastFileName(onChange) ?? [f("title"), s("dash"), f("upload_date")]).toEqual([f("title"), s("dash"), f("upload_date")]);
    expect(screen.getByRole("combobox", { name: en["fileName.bubble.dateFormat"] })).toBeTruthy();
  });

  it("a date can use a custom format, and go back to the list", async () => {
    const { onChange, view } = setup([f("title"), s("dash"), f("upload_date")]);
    fireEvent.click(within(open(2)).getByRole("button", { name: en["fileName.bubble.customDate"] }));
    const box = screen.getByRole("textbox", { name: en["fileName.bubble.customDateLabel"] });
    expect(screen.queryByRole("combobox", { name: en["fileName.bubble.dateFormat"] })).toBeNull();
    fireEvent.change(box, { target: { value: "%d %B" } });
    fireEvent.blur(box);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ fileName: [f("title"), s("dash"), f("upload_date", { customDate: "%d %B" })] }));
    view.unmount();
    const again = setup([f("title"), s("dash"), f("upload_date", { customDate: "%d %B" })]);
    fireEvent.click(within(open(2)).getByRole("button", { name: en["fileName.bubble.presetDate"] }));
    expect(again.onChange).toHaveBeenLastCalledWith({ fileName: [f("title"), s("dash"), f("upload_date")] });
  });

  it("the bubble header shows the name, the code and the group", () => {
    setup([f("uploader")]);
    const bubble = open(0);
    expect(within(bubble).getByText(en["fileName.field.uploader"])).toBeTruthy();
    expect(within(bubble).getByText("%(uploader)s")).toBeTruthy();
    expect(within(bubble).getByText(en["fileName.group.common"])).toBeTruthy();
    fireEvent.click(within(bubble).getByRole("button", { name: en["fileName.bubble.close"] }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("</> shows the template from Rust and toggles back", async () => {
    const { onChange, view } = setup([f("title")]);
    const toggle = screen.getByRole("button", { name: en["fileName.raw"] });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect((await screen.findByTestId("file-name-raw")).textContent).toBe("%(title)s.%(ext)s");
    expect(ipcMock.profileOutputTemplate).toHaveBeenCalledWith({ id: "p1" });
    expect(screen.queryByTestId("file-name-box")).toBeNull();
    // A changed list is read again.
    ipcMock.profileOutputTemplate.mockResolvedValueOnce("%(id)s.%(ext)s");
    view.rerender(<FileNameEditor settings={naming([f("id")])} profileId="p1" onChange={onChange} />);
    await waitFor(() => expect(screen.getByTestId("file-name-raw").textContent).toBe("%(id)s.%(ext)s"));
    fireEvent.click(toggle);
    expect(screen.getByTestId("file-name-box")).toBeTruthy();
    expect(screen.queryByTestId("file-name-raw")).toBeNull();
  });

  it("</> never shows another profile's template, and says when it cannot read one", async () => {
    const { onChange, view } = setup([f("title")]);
    fireEvent.click(screen.getByRole("button", { name: en["fileName.raw"] }));
    await waitFor(() => expect(screen.getByTestId("file-name-raw").textContent).toBe("%(title)s.%(ext)s"));
    let fail: (e: Error) => void = () => {};
    ipcMock.profileOutputTemplate.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    view.rerender(<FileNameEditor settings={naming([f("title")])} profileId="p2" onChange={onChange} />);
    expect(screen.getByTestId("file-name-raw").textContent).toBe("");
    fail(new Error("no"));
    await waitFor(() => expect(screen.getByTestId("file-name-raw").textContent).toBe(en["fileName.rawError"]));
  });

  it("example shows folders with the Windows separator", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    setup([f("uploader", { folder: true }), f("title")]);
    expect(screen.getByTestId("file-name-example").textContent).toContain("Rick Astley\\Never Gonna Give You Up.mp4");
  });

  it("--OUTPUT label is shown", () => {
    setup([f("title")]);
    expect(within(screen.getByTestId("file-name-editor")).getByText("--OUTPUT")).toBeTruthy();
  });

  it("a field picked from the menu is added; a new date comes as YYYY-MM-DD", () => {
    const { onChange } = setup([f("title")]);
    fireEvent.focus(screen.getByPlaceholderText(en["fileName.search"]));
    const opt = screen.getAllByRole("option").find(o => o.getAttribute("data-name") === en["fileName.field.upload_date"])!;
    fireEvent.click(opt);
    expect(lastFileName(onChange)).toEqual([f("title"), f("upload_date", { dateFormat: "ymd-dash" })]);
  });

  it("the cross removes a section", () => {
    const { onChange } = setup([f("title"), s("dash"), f("id")]);
    fireEvent.click(screen.getByRole("button", { name: `${en["fileName.removePart"]} ${en["fileName.field.id"]}` }));
    expect(lastFileName(onChange)).toEqual([f("title"), s("dash")]);
  });

  it("Escape closes the bubble", () => {
    setup([f("title")]);
    open(0);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
