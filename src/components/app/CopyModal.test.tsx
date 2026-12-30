// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyModal, copyName } from "./CopyModal";

const props = {
  open: true,
  source: "Video Test",
  name: "",
  copyHelpOpen: false,
  copyInputFocused: false,
  onClose: vi.fn(),
  onChangeName: vi.fn(),
  onToggleHelp: vi.fn(),
  onFocus: vi.fn(),
  onBlur: vi.fn(),
  onConfirm: vi.fn()
};

describe("copyName", () => {
  it("uses the typed name, trimmed", () => {
    expect(copyName("  Mine ", "Video Test")).toBe("Mine");
  });

  it("falls back to the suggested name the box shows when nothing is typed", () => {
    expect(copyName("", "Video Test")).toBe("Video Test-copy");
    expect(copyName("   ", "Video Test")).toBe("Video Test-copy");
  });
});

describe("CopyModal", () => {
  afterEach(() => cleanup());

  it("lets an empty box create the copy under the suggested name", () => {
    const onConfirm = vi.fn();
    render(<CopyModal {...props} onConfirm={onConfirm} />);
    const create = screen.getByRole("button", { name: /create/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
