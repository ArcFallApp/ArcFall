// @vitest-environment jsdom
// The settings window's focus trap.
import { afterEach, describe, expect, it } from "vitest";
import { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useFocusTrap } from "./useSettingsLayer";

function Panel() {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true, () => false);
  return (
    <div ref={ref} tabIndex={-1}>
      <button type="button">first</button>
      <div data-testid="popup" tabIndex={-1}>
        <button type="button">inside</button>
        <button type="button" tabIndex={-1}>
          skipped
        </button>
      </div>
      <button type="button">last</button>
    </div>
  );
}

describe("useFocusTrap", () => {
  afterEach(cleanup);

  it("Tab from an element outside the tab order goes to the next control after it, Shift+Tab to the one before", () => {
    render(<Panel />);
    const popup = screen.getByTestId("popup");
    popup.focus();
    fireEvent.keyDown(popup, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("inside"));
    popup.focus();
    fireEvent.keyDown(popup, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText("first"));
  });

  it("a control taken out of the tab order (tabindex -1) is skipped", () => {
    render(<Panel />);
    const inside = screen.getByText("inside");
    inside.focus();
    fireEvent.keyDown(inside, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("last"));
  });
});
