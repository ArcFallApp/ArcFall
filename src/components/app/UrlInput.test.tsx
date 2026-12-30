// @vitest-environment jsdom
// The URL bar: Smart Mode switch and chip, profile shortcuts (subtitles, archive), clear button.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UrlInput } from "./UrlInput";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const en = translations.english;

const props = (over: Partial<React.ComponentProps<typeof UrlInput>> = {}): React.ComponentProps<typeof UrlInput> => ({
  url: "",
  clipboardEnabled: false,
  onToggleClipboard: vi.fn(),
  onUrlChange: vi.fn(),
  onSubmit: vi.fn(),
  onRedo: vi.fn(),
  onClear: vi.fn(),
  onOpenFollow: vi.fn(),
  smartMode: false,
  onToggleSmart: vi.fn(),
  chip: null,
  subsOn: false,
  onToggleSubs: vi.fn(),
  archiveOn: false,
  onToggleArchive: vi.fn(),
  cookiesOn: false,
  cookiesBrowser: "none",
  onToggleCookies: vi.fn(),
  onPickCookieBrowser: vi.fn(),
  profileName: "Default",
  askMode: "off",
  onAskPress: vi.fn(),
  partsMode: "off",
  onPartsPress: vi.fn(),
  ...over
});

const accent = (el: HTMLElement) => el.className.includes("text-[var(--accent)]");

describe("UrlInput", () => {
  beforeEach(() => useMenuStore.setState({ language: "english" }));
  afterEach(cleanup);

  it("has no metadata-refresh button", () => {
    render(<UrlInput {...props()} />);
    expect(screen.queryByTitle(en["url.action.refresh"] ?? "Refresh metadata")).toBeNull();
  });

  it("ask_button_states", () => {
    const onAskPress = vi.fn();
    const { rerender } = render(<UrlInput {...props({ onAskPress })} />);
    const button = () => screen.getByRole("button", { name: /^Ask for format/ });
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(button().title).toBe(en["url.action.askFormat.off"]);
    expect(accent(button())).toBe(false);
    fireEvent.click(button());
    expect(onAskPress).toHaveBeenLastCalledWith(false);
    fireEvent.click(button(), { shiftKey: true });
    expect(onAskPress).toHaveBeenLastCalledWith(true);

    rerender(<UrlInput {...props({ onAskPress, askMode: "once" })} />);
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(button().title).toBe(en["url.action.askFormat.once"]);
    expect(accent(button())).toBe(true);

    rerender(<UrlInput {...props({ onAskPress, askMode: "always" })} />);
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(button().title).toBe(en["url.action.askFormat.always"]);
    // always looks different from once
    expect(accent(button())).toBe(false);
    expect(button().dataset.mode).toBe("always");

    // Shift+Enter / Shift+Space toggle "always" from the keyboard; plain Enter is a click
    onAskPress.mockClear();
    fireEvent.keyDown(button(), { key: "Enter", shiftKey: true });
    expect(onAskPress).toHaveBeenCalledWith(true);
    fireEvent.keyDown(button(), { key: " ", shiftKey: true });
    expect(onAskPress).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(button(), { key: "Enter" });
    expect(onAskPress).toHaveBeenCalledTimes(2);
  });

  it("the parts button shows its mode and calls onPartsPress with shift", () => {
    const onPartsPress = vi.fn();
    const { rerender } = render(<UrlInput {...props({ onPartsPress })} />);
    const button = () => screen.getByRole("button", { name: /^Choose parts/ });
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(button().title).toBe(en["url.action.pickParts.off"]);
    fireEvent.click(button());
    expect(onPartsPress).toHaveBeenLastCalledWith(false);
    fireEvent.click(button(), { shiftKey: true });
    expect(onPartsPress).toHaveBeenLastCalledWith(true);
    rerender(<UrlInput {...props({ onPartsPress, partsMode: "once" })} />);
    expect(button().dataset.mode).toBe("once");
    expect(button().title).toBe(en["url.action.pickParts.once"]);
    expect(accent(button())).toBe(true);
    rerender(<UrlInput {...props({ onPartsPress, partsMode: "always" })} />);
    expect(button().dataset.mode).toBe("always");
    expect(button().title).toBe(en["url.action.pickParts.always"]);
    onPartsPress.mockClear();
    fireEvent.keyDown(button(), { key: "Enter", shiftKey: true });
    expect(onPartsPress).toHaveBeenCalledWith(true);
  });

  it("cookie button without a browser opens the list; picking one reports it", () => {
    const onToggleCookies = vi.fn();
    const onPickCookieBrowser = vi.fn();
    render(<UrlInput {...props({ onToggleCookies, onPickCookieBrowser })} />);
    const button = screen.getByTitle("Browser cookies in Default: off");
    expect(accent(button)).toBe(false);
    fireEvent.click(button);
    expect(onToggleCookies).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Firefox/ }));
    expect(onPickCookieBrowser).toHaveBeenCalledWith("firefox");
  });

  it("cookie button with a browser toggles in one click, no list", () => {
    const onToggleCookies = vi.fn();
    render(<UrlInput {...props({ cookiesBrowser: "firefox", onToggleCookies })} />);
    fireEvent.click(screen.getByTitle("Browser cookies in Default: off"));
    expect(onToggleCookies).toHaveBeenCalled();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  it("right click opens the list even with a browser chosen", () => {
    render(<UrlInput {...props({ cookiesBrowser: "firefox" })} />);
    fireEvent.contextMenu(screen.getByTitle("Browser cookies in Default: off"));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(6);
  });

  it("clicking the cookie button while its list is open only closes the list", async () => {
    const onToggleCookies = vi.fn();
    render(<UrlInput {...props({ cookiesBrowser: "firefox", onToggleCookies })} />);
    const button = screen.getByTitle("Browser cookies in Default: off");
    fireEvent.contextMenu(button);
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(6);
    fireEvent.click(button);
    expect(onToggleCookies).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("with a browser chosen the cookie button is a switch that says how to change the browser", () => {
    const { rerender } = render(<UrlInput {...props({ cookiesBrowser: "firefox" })} />);
    const button = () => screen.getByTitle(/^Browser cookies in Default/);
    // A click toggles, so it does not claim to open a menu.
    expect(button().getAttribute("aria-haspopup")).toBeNull();
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(button().getAttribute("aria-description")).toBe(en["url.action.cookieChange"]);
    fireEvent.contextMenu(button());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    rerender(<UrlInput {...props({ cookiesBrowser: "firefox", cookiesOn: true })} />);
    expect(button().getAttribute("aria-pressed")).toBe("true");
  });

  it("without a browser the cookie button opens a list and says so", () => {
    render(<UrlInput {...props()} />);
    const button = screen.getByTitle(/^Browser cookies in Default/);
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-description")).toBeNull();
  });

  it("cookies on: the button lights up and names the browser", () => {
    render(<UrlInput {...props({ cookiesOn: true, cookiesBrowser: "firefox", profileName: "Müzik" })} />);
    expect(accent(screen.getByTitle("Browser cookies in Müzik: on — Firefox"))).toBe(true);
  });

  it("the clear button shows only with a link and clears it", () => {
    const { rerender } = render(<UrlInput {...props()} />);
    expect(screen.queryByRole("button", { name: en["url.action.clear"] })).toBeNull();
    const onClear = vi.fn();
    rerender(<UrlInput {...props({ url: "https://e.com/v", onClear })} />);
    fireEvent.click(screen.getByRole("button", { name: en["url.action.clear"] }));
    expect(onClear).toHaveBeenCalled();
  });

  it("Smart Mode, subtitles and archive light up when on and call their toggles", () => {
    const onToggleSmart = vi.fn();
    const onToggleSubs = vi.fn();
    const onToggleArchive = vi.fn();
    const { rerender } = render(<UrlInput {...props({ onToggleSmart, onToggleSubs, onToggleArchive })} />);
    const smartOff = screen.getByTitle(en["url.action.smart.off"]);
    expect(accent(smartOff)).toBe(false);
    fireEvent.click(smartOff);
    expect(onToggleSmart).toHaveBeenCalled();
    const subsOff = screen.getByTitle("Subtitles in Default: off");
    expect(accent(subsOff)).toBe(false);
    fireEvent.click(subsOff);
    expect(onToggleSubs).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Download archive in Default: off"));
    expect(onToggleArchive).toHaveBeenCalled();

    rerender(<UrlInput {...props({ smartMode: true, subsOn: true, archiveOn: true, profileName: "Müzik" })} />);
    expect(accent(screen.getByTitle(en["url.action.smart.on"]))).toBe(true);
    expect(accent(screen.getByTitle("Subtitles in Müzik: on"))).toBe(true);
    expect(accent(screen.getByTitle("Download archive in Müzik: on"))).toBe(true);
  });

  it("the chip names the profile and toggles; a skipped chip is struck through", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<UrlInput {...props({ url: "https://soundcloud.com/a", smartMode: true, chip: { name: "Müzik", skipped: false, onToggle } })} />);
    const chip = screen.getByRole("button", { name: /Müzik/ });
    expect(chip.textContent).toContain("Müzik");
    fireEvent.click(chip);
    expect(onToggle).toHaveBeenCalled();
    rerender(<UrlInput {...props({ url: "https://soundcloud.com/a", smartMode: true, chip: { name: "Müzik", skipped: true, onToggle } })} />);
    const skipped = screen.getByTitle(en["url.chip.skipped"]);
    // Only the profile name is struck through, not "With".
    expect(skipped.className).not.toContain("line-through");
    const struck = Array.from(skipped.querySelectorAll(".line-through")).map(el => el.textContent);
    expect(struck.length).toBeGreaterThan(0);
    expect(struck.every(text => text === "Müzik")).toBe(true);
  });

  it("the chip is a toggle: pressed while the rule applies, and a skipped one says so to screen readers", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<UrlInput {...props({ url: "https://soundcloud.com/a", smartMode: true, chip: { name: "Müzik", skipped: false, onToggle } })} />);
    expect(screen.getByRole("button", { name: /Müzik/ }).getAttribute("aria-pressed")).toBe("true");
    rerender(<UrlInput {...props({ url: "https://soundcloud.com/a", smartMode: true, chip: { name: "Müzik", skipped: true, onToggle } })} />);
    const skipped = screen.getByRole("button", { name: /Müzik/ });
    expect(skipped.getAttribute("aria-pressed")).toBe("false");
    expect(skipped.getAttribute("aria-label")).toContain(en["url.chip.skipped"]);
  });
});
