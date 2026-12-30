// @vitest-environment jsdom
// The file-name box: pills for the sections, a locked extension, a search menu.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TemplateBox } from "./TemplateBox";
import type { Mods, Section, SepKey } from "../../lib/ipc/types";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const en = translations.english;

const f = (field: string, mods?: Mods): Section =>
  mods ? { kind: "field", field, mods } : { kind: "field", field };
const s = (sep: SepKey): Section => ({ kind: "sep", sep });

const setup = (sections: Section[]) => {
  const onChange = vi.fn();
  const onOpen = vi.fn();
  render(<TemplateBox sections={sections} onChange={onChange} openIndex={null} onOpen={onOpen} />);
  return { onChange, onOpen };
};

const search = () => screen.getByPlaceholderText(en["fileName.search"]);
const pills = () => screen.getAllByTestId(/^file-name-pill-\d+$/);
const option = (name: string) => screen.getAllByRole("option").find(o => o.getAttribute("data-name") === name)!;
const menuNames = () => within(screen.getByRole("listbox")).getAllByRole("option").map(o => o.getAttribute("data-name"));

describe("TemplateBox", () => {
  beforeEach(() => useMenuStore.setState({ language: "english" }));
  afterEach(cleanup);

  it("shows one pill per section and a locked extension last", () => {
    setup([f("uploader"), s("dash"), f("title")]);
    expect(pills().map(p => p.textContent)).toEqual([en["fileName.field.uploader"], " - ", en["fileName.field.title"]]);
    const ext = screen.getByTestId("file-name-extension");
    expect(ext.textContent).toContain(en["fileName.extension"]);
    expect(ext.getAttribute("draggable")).toBe("false");
    expect(within(ext).queryByRole("button")).toBeNull();
    // The extension comes after the last pill.
    expect(pills()[2].compareDocumentPosition(ext) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("typing filters the menu by name and code", () => {
    setup([f("title")]);
    fireEvent.focus(search());
    fireEvent.change(search(), { target: { value: "date" } });
    expect(menuNames()).toEqual([en["fileName.field.upload_date"], en["fileName.field.release_date"], en["fileName.field.modified_date"]]);
    fireEvent.change(search(), { target: { value: "%(n_entries" } });
    expect(menuNames()).toEqual([en["fileName.field.n_entries"]]);
  });

  it("picking adds before the extension and keeps the menu open with an empty query", () => {
    const { onChange } = setup([f("title")]);
    fireEvent.focus(search());
    fireEvent.change(search(), { target: { value: "upl" } });
    fireEvent.click(option(en["fileName.field.uploader"]));
    expect(onChange).toHaveBeenCalledWith([f("title"), f("uploader")]);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect((search() as HTMLInputElement).value).toBe("");
  });

  it("the same field can be added twice", () => {
    const { onChange } = setup([f("title")]);
    fireEvent.focus(search());
    fireEvent.change(search(), { target: { value: "Title" } });
    fireEvent.click(option(en["fileName.field.title"]));
    expect(onChange).toHaveBeenCalledWith([f("title"), f("title")]);
  });

  it("separators are in their own group and show their text", () => {
    const { onChange } = setup([f("title")]);
    fireEvent.focus(search());
    const group = screen.getByRole("group", { name: en["fileName.group.sep"] });
    const items = within(group).getAllByRole("option");
    expect(items).toHaveLength(9);
    expect(items[0].textContent).toContain(en["fileName.sep.dash"]);
    expect(items[0].textContent).toContain("-");
    fireEvent.click(items[5]);
    expect(onChange).toHaveBeenCalledWith([f("title"), s("bracketOpen")]);
  });

  it("the menu offers no slash when five folder levels are used", () => {
    setup([f("uploader", { folder: true }), s("slash"), f("id"), s("slash"), f("channel"), s("slash"), f("album"), s("slash"), f("title")]);
    fireEvent.focus(search());
    const group = screen.getByRole("group", { name: en["fileName.group.sep"] });
    expect(within(group).getAllByRole("option").map(o => o.getAttribute("data-name"))).not.toContain(en["fileName.sep.slash"]);
    expect(within(group).getAllByRole("option")).toHaveLength(8);
  });

  it("at forty sections the search is off and says so", () => {
    setup(Array.from({ length: 40 }, (_, i) => (i % 2 ? s("dash") : f("title"))));
    const input = screen.getByLabelText(en["fileName.search"]) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe(en["fileName.sectionsFull"]);
    fireEvent.focus(input);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("the search taking focus closes an open bubble, so one Escape closes one popup", () => {
    const onOpen = vi.fn();
    render(<TemplateBox sections={[f("title")]} onChange={vi.fn()} openIndex={0} onOpen={onOpen} />);
    fireEvent.focus(search());
    expect(onOpen).toHaveBeenCalledWith(null);
  });

  it("an open pill shows no drag hint over its bubble", () => {
    render(<TemplateBox sections={[f("title"), f("id")]} onChange={vi.fn()} openIndex={0} onOpen={vi.fn()} />);
    expect(pills()[0].getAttribute("title")).toBeNull();
    expect(pills()[1].getAttribute("title")).toBe(en["fileName.dragHint"]);
  });

  it("the search is a combobox that names the menu and its active option", () => {
    setup([f("title")]);
    const input = screen.getByRole("combobox", { name: en["fileName.search"] });
    expect(input.getAttribute("aria-expanded")).toBe("false");
    fireEvent.focus(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const listbox = screen.getByRole("listbox");
    expect(input.getAttribute("aria-controls")).toBe(listbox.id);
    const first = screen.getAllByRole("option")[0];
    expect(input.getAttribute("aria-activedescendant")).toBe(first.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1].id);
  });

  it("Escape and outside click close the menu", () => {
    setup([f("title")]);
    fireEvent.focus(search());
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.focus(search());
    fireEvent.mouseDown(search());
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("arrow keys and Enter pick", () => {
    const { onChange } = setup([f("title")]);
    fireEvent.focus(search());
    fireEvent.change(search(), { target: { value: "date" } });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowUp" });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith([f("title"), f("release_date", { dateFormat: "ymd-dash" })]);
  });

  it("Enter and arrows typed elsewhere do not pick", () => {
    const onChange = vi.fn();
    render(
      <div>
        <TemplateBox sections={[f("title")]} onChange={onChange} openIndex={null} onOpen={vi.fn()} />
        <input data-testid="other" />
      </div>
    );
    fireEvent.focus(search());
    fireEvent.keyDown(screen.getByTestId("other"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByTestId("other"), { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
  });

  it("drag reorders", () => {
    const { onChange } = setup([f("title"), s("dash"), f("uploader")]);
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "", effectAllowed: "" };
    fireEvent.dragStart(pills()[2], { dataTransfer });
    fireEvent.drop(pills()[0], { dataTransfer });
    expect(onChange).toHaveBeenCalledWith([f("uploader"), f("title"), s("dash")]);
  });

  it("Alt+arrows move the focused pill, which keeps the focus", () => {
    const onChange = vi.fn();
    const box = (sections: Section[]) => <TemplateBox sections={sections} onChange={onChange} openIndex={null} onOpen={vi.fn()} />;
    const view = render(box([f("title"), s("dash"), f("uploader")]));
    const pillButton = (i: number) => within(pills()[i]).getAllByRole("button")[0];
    expect(pillButton(0).getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowLeft Alt+ArrowRight");
    pillButton(0).focus();
    // Nothing comes before the first; a plain arrow is not a move.
    fireEvent.keyDown(pillButton(0), { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(pillButton(0), { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(pillButton(0), { key: "ArrowRight", altKey: true });
    expect(onChange).toHaveBeenCalledWith([s("dash"), f("title"), f("uploader")]);
    view.rerender(box([s("dash"), f("title"), f("uploader")]));
    expect(document.activeElement).toBe(pillButton(1));
    fireEvent.keyDown(pillButton(1), { key: "ArrowLeft", altKey: true });
    expect(onChange).toHaveBeenLastCalledWith([f("title"), s("dash"), f("uploader")]);
    view.rerender(box([f("title"), s("dash"), f("uploader")]));
    expect(document.activeElement).toBe(pillButton(0));
    // The last cannot go past the extension.
    onChange.mockClear();
    fireEvent.keyDown(pillButton(2), { key: "ArrowRight", altKey: true });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("text dropped from elsewhere moves no pill", () => {
    const { onChange } = setup([f("title"), s("dash"), f("uploader")]);
    const dataTransfer = { getData: () => "2", effectAllowed: "" };
    fireEvent.drop(pills()[0], { dataTransfer });
    // A drag that ended outside the box does not count for a later drop either.
    const data = new Map<string, string>();
    const own = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "", effectAllowed: "" };
    fireEvent.dragStart(pills()[2], { dataTransfer: own });
    fireEvent.dragEnd(pills()[2], { dataTransfer: own });
    fireEvent.drop(pills()[0], { dataTransfer });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("cross removes", () => {
    const { onChange } = setup([f("title"), s("dash"), f("uploader")]);
    fireEvent.click(within(pills()[1]).getByRole("button", { name: `${en["fileName.removePart"]} ${en["fileName.sep.dash"]}` }));
    expect(onChange).toHaveBeenCalledWith([f("title"), f("uploader")]);
  });

  it("the last field cannot be removed", () => {
    setup([f("title"), s("dash")]);
    expect(within(pills()[0]).queryByRole("button", { name: new RegExp(en["fileName.removePart"]) })).toBeNull();
    expect(within(pills()[1]).getByRole("button", { name: new RegExp(en["fileName.removePart"]) })).toBeTruthy();
  });

  it("clicking a pill opens it", () => {
    const { onOpen } = setup([f("title"), s("dash"), f("uploader")]);
    fireEvent.click(within(pills()[2]).getByRole("button", { name: en["fileName.field.uploader"] }));
    expect(onOpen).toHaveBeenCalledWith(2);
  });

  it("a folder pill shows a folder mark", () => {
    setup([f("uploader", { folder: true }), f("title")]);
    expect(within(pills()[0]).getByTestId("file-name-folder-mark")).toBeTruthy();
    expect(within(pills()[1]).queryByTestId("file-name-folder-mark")).toBeNull();
  });

  it("every field and group has a label in both languages", async () => {
    const { FIELDS, GROUPS } = await import("../../features/fileName/fields");
    for (const lang of [translations.english, translations.turkish]) {
      for (const fd of FIELDS) expect(lang[`fileName.field.${fd.key}`], fd.key).toBeTruthy();
      for (const g of [...GROUPS, "sep"]) expect(lang[`fileName.group.${g}`], g).toBeTruthy();
    }
  });
});
