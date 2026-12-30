// @vitest-environment jsdom
// The folder window of the main screen: the folder and the shared file-name editor.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { PathModal } from "./PathModal";
import type { NamingSettings } from "../../features/fileName/exampleName";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const en = translations.english;

const naming: NamingSettings = {
  fileName: [{ kind: "field", field: "title" }, { kind: "sep", sep: "dash" }, { kind: "field", field: "id" }],
  audioOnly: false,
  audioFormat: "mp3",
  remuxVideo: "none",
  recodeVideo: "none"
};

const setup = () => {
  const onNamingChange = vi.fn();
  render(
    <PathModal
      outputDir="C:\\Downloads"
      pathInput="C:\\Downloads"
      pathTouched={false}
      pathExists
      naming={naming}
      namingProfileId="default"
      onNamingChange={onNamingChange}
      showPathTooltip={false}
      pathModalOpen
      onToggleTooltip={vi.fn()}
      onToggleModal={vi.fn()}
      onCloseModal={vi.fn()}
      onBrowse={vi.fn()}
      onPrimePath={vi.fn()}
      pathButtonRef={createRef()}
      pathRef={createRef()}
    />
  );
  return { onNamingChange };
};

describe("PathModal", () => {
  beforeEach(() => useMenuStore.setState({ language: "english" }));
  afterEach(cleanup);

  it("the folder window shows the box", () => {
    setup();
    const editor = screen.getByTestId("file-name-editor");
    expect(within(editor).getByTestId("file-name-box")).toBeTruthy();
    expect(within(editor).getByText(en["folderpath.fileTemplate"])).toBeTruthy();
    expect(within(editor).getByRole("button", { name: en["fileName.raw"] })).toBeTruthy();
    expect(within(editor).getByTestId("file-name-example").textContent).toContain("Never Gonna Give You Up - dQw4w9WgXcQ.mp4");
  });

  it("a change in the window goes out as the same patch the settings send", () => {
    const { onNamingChange } = setup();
    fireEvent.click(screen.getByRole("button", { name: `${en["fileName.removePart"]} ${en["fileName.sep.dash"]}` }));
    expect(onNamingChange).toHaveBeenCalledWith({ fileName: [{ kind: "field", field: "title" }, { kind: "field", field: "id" }] });
  });
});
