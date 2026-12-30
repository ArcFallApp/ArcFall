// @vitest-environment jsdom
// Expert mode's hand-written template: the editable text, Rust's check and example, the locked
// extension and the way back to the pills.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileNameEditor } from "./FileNameEditor";
import { fieldSnippet } from "./CustomTemplateBox";
import { fieldByKey } from "../../features/fileName/fields";
import type { NamingSettings } from "../../features/fileName/exampleName";
import type { CustomTemplatePreview, Section } from "../../lib/ipc/types";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const ipcMock = vi.hoisted(() => ({
  profileOutputTemplate: vi.fn(async () => "%(title)s.%(ext)s"),
  customTemplatePreview: vi.fn(
    async ({ text }: { text: string }): Promise<CustomTemplatePreview> => ({ example: `ex:${text.trim()}`, error: null, normalized: text.trim() })
  )
}));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const en = translations.english;
const title: Section[] = [{ kind: "field", field: "title" }];

const naming = (over: Partial<NamingSettings> = {}): NamingSettings => ({
  fileName: title,
  customTemplate: null,
  audioOnly: false,
  audioFormat: "mp3",
  remuxVideo: "none",
  recodeVideo: "none",
  ...over
});

const setup = (over: Partial<NamingSettings> = {}, expert = true) => {
  const onChange = vi.fn();
  const view = render(<FileNameEditor settings={naming(over)} profileId="p1" onChange={onChange} expert={expert} />);
  return { onChange, view };
};

const openRaw = () => fireEvent.click(screen.getByRole("button", { name: en["fileName.raw"] }));
const textbox = () => screen.findByRole("textbox", { name: en["fileName.customLabel"] }) as Promise<HTMLTextAreaElement>;

describe("CustomTemplateBox", () => {
  beforeEach(() => {
    useMenuStore.setState({ language: "english" });
    ipcMock.profileOutputTemplate.mockClear();
    // Back to the default answer, even when an earlier test failed before its own reset.
    ipcMock.customTemplatePreview.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("expert: the </> view is editable and starts from the pills' template without the extension", async () => {
    setup();
    openRaw();
    const box = await textbox();
    expect(box.value).toBe("%(title)s");
    expect(box.readOnly).toBe(false);
  });

  it("saves the normalized text once the preview has no error", async () => {
    const { onChange } = setup();
    openRaw();
    const box = await textbox();
    fireEvent.change(box, { target: { value: " %(id)s " } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ customTemplate: "%(id)s" }));
    expect(ipcMock.customTemplatePreview).toHaveBeenCalledWith({ text: " %(id)s " });
  });

  it("shows the error and does not save", async () => {
    const { onChange } = setup();
    openRaw();
    const box = await textbox();
    ipcMock.customTemplatePreview.mockResolvedValue({ example: null, error: "badChar", normalized: null });
    fireEvent.change(box, { target: { value: "a?b" } });
    const error = await screen.findByText(en["fileName.customError.badChar"]);
    expect(box.getAttribute("aria-describedby")).toBe(error.id);
    expect(box.value).toBe("a?b");
    expect(onChange).not.toHaveBeenCalled();
    ipcMock.customTemplatePreview.mockReset();
  });

  it("while the text has an error the example shows a dash, not the pills' or an empty name", async () => {
    setup();
    openRaw();
    const box = await textbox();
    const example = screen.getByTestId("file-name-example");
    ipcMock.customTemplatePreview.mockResolvedValue({ example: null, error: "badChar", normalized: null });
    fireEvent.change(box, { target: { value: "a?b" } });
    await screen.findByText(en["fileName.customError.badChar"]);
    expect(example.textContent).toBe(`${en["fileName.exampleApprox"]} —`);
    ipcMock.customTemplatePreview.mockReset();
  });

  it("a saved template with an error typed over it: the example shows a dash", async () => {
    setup({ customTemplate: "%(id)s" });
    openRaw();
    const box = await textbox();
    const example = screen.getByTestId("file-name-example");
    await waitFor(() => expect(example.textContent).toBe(`${en["fileName.exampleApprox"]} ex:%(id)s.mp4`));
    ipcMock.customTemplatePreview.mockResolvedValue({ example: null, error: "badChar", normalized: null });
    fireEvent.change(box, { target: { value: "a?b" } });
    await screen.findByText(en["fileName.customError.badChar"]);
    expect(example.textContent).toBe(`${en["fileName.exampleApprox"]} —`);
    ipcMock.customTemplatePreview.mockReset();
  });

  it("leaving the text box checks and saves at once, without the typing pause", async () => {
    const { onChange } = setup();
    openRaw();
    const box = await textbox();
    await waitFor(() => expect(ipcMock.customTemplatePreview).toHaveBeenCalled());
    fireEvent.change(box, { target: { value: "%(id)s" } });
    fireEvent.blur(box);
    expect(ipcMock.customTemplatePreview).toHaveBeenLastCalledWith({ text: "%(id)s" });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ customTemplate: "%(id)s" }));
  });

  it("closing the </> view right after typing still saves the text", async () => {
    const { onChange } = setup();
    openRaw();
    const box = await textbox();
    await waitFor(() => expect(ipcMock.customTemplatePreview).toHaveBeenCalled());
    fireEvent.change(box, { target: { value: "%(id)s" } });
    openRaw();
    expect(ipcMock.customTemplatePreview).toHaveBeenCalledWith({ text: "%(id)s" });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ customTemplate: "%(id)s" }));
  });

  it("Back to pills drops a text still waiting for its check", async () => {
    const { onChange } = setup({ customTemplate: "%(id)s" });
    openRaw();
    const box = await textbox();
    await waitFor(() => expect(ipcMock.customTemplatePreview).toHaveBeenCalled());
    fireEvent.change(box, { target: { value: "%(title)s x" } });
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPills"] }));
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPillsYes"] }));
    await act(() => new Promise(r => setTimeout(r, 400)));
    expect(onChange.mock.calls).toEqual([[{ customTemplate: null }]]);
  });

  it("unchanged pill text does not switch to a custom template", async () => {
    const { onChange } = setup();
    openRaw();
    await textbox();
    await waitFor(() => expect(ipcMock.customTemplatePreview).toHaveBeenCalled());
    await act(() => new Promise(r => setTimeout(r, 400)));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("not expert: no textbox, the </> view stays read-only", async () => {
    setup({}, false);
    openRaw();
    expect(await screen.findByTestId("file-name-raw")).toHaveProperty("textContent", "%(title)s.%(ext)s");
    expect(screen.queryByRole("textbox", { name: en["fileName.customLabel"] })).toBeNull();
  });

  it("with a custom template the pills are replaced by the read-only text and a note", async () => {
    setup({ customTemplate: "%(id)s" }, false);
    const box = await textbox();
    expect(box.readOnly).toBe(true);
    expect(box.value).toBe("%(id)s");
    expect(screen.getByText(en["fileName.customExpertOnly"])).toBeTruthy();
    expect(screen.queryByTestId("file-name-box")).toBeNull();
  });

  it("expert with the </> view closed: read-only text and the in-use note", async () => {
    setup({ customTemplate: "%(id)s" });
    const box = await textbox();
    expect(box.readOnly).toBe(true);
    expect(screen.getByText(en["fileName.customInUse"])).toBeTruthy();
    expect(screen.queryByTestId("file-name-box")).toBeNull();
  });

  it("Back to pills asks first, then clears", async () => {
    const { onChange } = setup({ customTemplate: "%(id)s" }, false);
    await textbox();
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPills"] }));
    expect(screen.getByText(en["fileName.backToPillsConfirm"])).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en["fileName.cancel"] }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPills"] }));
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPillsYes"] }));
    expect(onChange).toHaveBeenCalledWith({ customTemplate: null });
  });

  it("after Back to pills the </> view shows the pills' template again, not the deleted text", async () => {
    // While a template is saved, Rust answers with it; once deleted, with the pills' one.
    ipcMock.profileOutputTemplate.mockResolvedValue("%(id)s.%(ext)s");
    const { onChange, view } = setup({ customTemplate: "%(id)s" });
    openRaw();
    expect((await textbox()).value).toBe("%(id)s");
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPills"] }));
    fireEvent.click(screen.getByRole("button", { name: en["fileName.backToPillsYes"] }));
    ipcMock.profileOutputTemplate.mockResolvedValue("%(title)s.%(ext)s");
    view.rerender(<FileNameEditor settings={naming()} profileId="p1" onChange={onChange} expert />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: en["fileName.customLabel"] })).toHaveProperty("value", "%(title)s"));
    ipcMock.profileOutputTemplate.mockReset();
    ipcMock.profileOutputTemplate.mockImplementation(async () => "%(title)s.%(ext)s");
  });

  it("below Expert, after Back to pills the </> view shows the pills' template", async () => {
    ipcMock.profileOutputTemplate.mockResolvedValue("%(id)s.%(ext)s");
    const { onChange, view } = setup({ customTemplate: "%(id)s" }, false);
    openRaw();
    await textbox();
    ipcMock.profileOutputTemplate.mockResolvedValue("%(title)s.%(ext)s");
    view.rerender(<FileNameEditor settings={naming()} profileId="p1" onChange={onChange} expert={false} />);
    await waitFor(() => expect(screen.getByTestId("file-name-raw").textContent).toBe("%(title)s.%(ext)s"));
    ipcMock.profileOutputTemplate.mockReset();
    ipcMock.profileOutputTemplate.mockImplementation(async () => "%(title)s.%(ext)s");
  });

  it("no Back to pills without a custom template", async () => {
    setup();
    openRaw();
    await textbox();
    expect(screen.queryByRole("button", { name: en["fileName.backToPills"] })).toBeNull();
  });

  it("the example is marked approximate and ends with the profile's extension", async () => {
    setup({ customTemplate: "%(id)s", audioOnly: true, audioFormat: "mp3" });
    const example = screen.getByTestId("file-name-example");
    await waitFor(() => expect(example.textContent).toBe(`${en["fileName.exampleApprox"]} ex:%(id)s.mp3`));
  });

  it("the extension is locked and outside the textbox", async () => {
    setup({ customTemplate: "%(id)s" });
    const box = await textbox();
    // A screen reader reads the badge's text and why it is locked (no aria-label on a plain span).
    const ext = screen.getByText(en["fileName.extLocked"]).parentElement!;
    expect(ext.textContent).toContain(".%(ext)s");
    expect(ext.hasAttribute("aria-label")).toBe(false);
    expect(box.value).not.toContain("%(ext)s");
  });

  it("the error region is there before the first error, so a screen reader announces it", async () => {
    setup();
    openRaw();
    const box = await textbox();
    const live = screen.getByTestId("file-name-editor").querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live!.textContent).toBe("");
    ipcMock.customTemplatePreview.mockResolvedValue({ example: null, error: "badChar", normalized: null });
    fireEvent.change(box, { target: { value: "a?b" } });
    await screen.findByText(en["fileName.customError.badChar"]);
    expect(screen.getByTestId("file-name-editor").querySelector('[aria-live="polite"]')).toBe(live);
  });

  const search = () => screen.getByRole("combobox", { name: en["fileName.search"] });
  const option = (name: string) => screen.getAllByRole("option").find(o => o.dataset.name === name)!;

  it("a picked field is written at the cursor", async () => {
    setup({ customTemplate: "AB" });
    openRaw();
    const box = await textbox();
    box.setSelectionRange(1, 1);
    fireEvent.select(box);
    fireEvent.focus(search());
    fireEvent.click(option(en["fileName.field.title"]));
    expect(box.value).toBe("A%(title)sB");
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect([box.selectionStart, box.selectionEnd]).toEqual([10, 10]);
  });

  it("a picked field replaces the selected text", async () => {
    setup({ customTemplate: "AxxB" });
    openRaw();
    const box = await textbox();
    box.setSelectionRange(1, 3);
    fireEvent.select(box);
    fireEvent.focus(search());
    fireEvent.click(option(en["fileName.field.id"]));
    expect(box.value).toBe("A%(id)sB");
  });

  it("a picked date field gets a date format", async () => {
    setup({ customTemplate: "" as string });
    openRaw();
    const box = await textbox();
    fireEvent.focus(search());
    fireEvent.click(option(en["fileName.field.upload_date"]));
    expect(box.value).toBe("%(upload_date>%Y-%m-%d)s");
  });

  it("the menu shows no separators in the hand-written box", async () => {
    setup({ customTemplate: "AB" });
    openRaw();
    await textbox();
    fireEvent.focus(search());
    expect(screen.queryByRole("group", { name: en["fileName.group.sep"] })).toBeNull();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(10);
  });

  it("no search box when the text is read-only", async () => {
    setup({ customTemplate: "AB" });
    await textbox();
    expect(screen.queryByRole("combobox", { name: en["fileName.search"] })).toBeNull();
  });

  it("fieldSnippet writes the first name of the expression", () => {
    expect(fieldSnippet(fieldByKey("uploader")!)).toBe("%(uploader,channel)s");
    expect(fieldSnippet(fieldByKey("release_date")!)).toBe("%(release_date>%Y-%m-%d)s");
    expect(fieldSnippet(fieldByKey("view_count")!)).toBe("%(view_count)s");
    expect(fieldSnippet(fieldByKey("tags")!)).toBe("%(tags)l");
  });
});
