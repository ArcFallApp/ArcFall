// @vitest-environment jsdom
// The browser list the 🍪 button (and "Retry with cookies") opens.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { CookieBrowserMenu } from "./CookieBrowserMenu";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const en = translations.english;

function Harness(props: Partial<React.ComponentProps<typeof CookieBrowserMenu>>) {
  const anchor = useRef<HTMLButtonElement>(null);
  // Opened after the first render, as in the app: the popover needs its anchor mounted.
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(true), []);
  return (
    <>
      <button ref={anchor}>anchor</button>
      <CookieBrowserMenu open={open} anchorRef={anchor} onClose={vi.fn()} onPick={vi.fn()} {...props} />
    </>
  );
}

describe("CookieBrowserMenu", () => {
  beforeEach(() => useMenuStore.setState({ language: "english" }));
  afterEach(cleanup);

  it("lists the six browsers in order, Firefox recommended, with the notes", () => {
    render(<Harness />);
    const rows = screen.getAllByRole("menuitemradio");
    expect(rows.map(r => r.getAttribute("data-browser"))).toEqual(["firefox", "chrome", "edge", "brave", "opera", "vivaldi"]);
    expect(rows[0].textContent).toContain(en["url.cookie.recommended"]);
    for (const i of [1, 2]) expect(rows[i].textContent).toContain(en["url.cookie.note.mostlyFails"]);
    for (const i of [3, 4, 5]) expect(rows[i].textContent).toContain(en["url.cookie.note.closedOnly"]);
  });

  it("picking a browser calls onPick with it, then closes", () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    render(<Harness onPick={onPick} onClose={onClose} />);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Firefox/ }));
    expect(onPick).toHaveBeenCalledWith("firefox");
    expect(onClose).toHaveBeenCalled();
  });

  it("the current browser is checked", () => {
    render(<Harness current="edge" />);
    expect(screen.getByRole("menuitemradio", { name: /^Edge/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: /^Firefox/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("Esc closes without a pick", () => {
    const onClose = vi.fn();
    const onPick = vi.fn();
    render(<Harness onClose={onClose} onPick={onPick} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("opening moves focus to the checked browser, else the first", async () => {
    render(<Harness current="brave" />);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-browser")).toBe("brave"));
    cleanup();
    render(<Harness />);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-browser")).toBe("firefox"));
  });

  it("arrow keys, Home and End move between browsers, wrapping at the ends", async () => {
    render(<Harness />);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-browser")).toBe("firefox"));
    const focused = () => document.activeElement?.getAttribute("data-browser");
    const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
    key("ArrowDown");
    expect(focused()).toBe("chrome");
    key("ArrowUp");
    key("ArrowUp");
    expect(focused()).toBe("vivaldi");
    key("ArrowDown");
    expect(focused()).toBe("firefox");
    key("End");
    expect(focused()).toBe("vivaldi");
    key("Home");
    expect(focused()).toBe("firefox");
  });

  it("Esc gives focus back to the button that opened the list", async () => {
    render(<Harness />);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-browser")).toBe("firefox"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement?.textContent).toBe("anchor");
  });
});
