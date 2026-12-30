// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("../WindowControls", () => ({ WindowControls: () => null }));
import { Header } from "./Header";

const renderHeader = (line: { colors: string[] | null; flowing: boolean; thick: boolean }) =>
  render(
    <Header
      menus={[]}
      openMenu={null}
      onToggleMenu={() => {}}
      onCloseMenus={() => {}}
      onOpenLibrary={() => {}}
      onOpenSettings={() => {}}
      onSelectMenuItem={() => {}}
      line={line}
      timer={<span data-timer-slot />}
    />
  );

const lineEl = (c: HTMLElement) => c.querySelector("[data-flowing]") as HTMLElement;

describe("Header top line", () => {
  afterEach(cleanup);

  it("wears the day's colours, thick on a special day", () => {
    const { container } = renderHeader({ colors: ["#e30a17", "#ffffff", "#e30a17"], flowing: true, thick: true });
    const el = lineEl(container);
    expect(el.style.backgroundImage).toBe("linear-gradient(90deg, rgb(227, 10, 23), rgb(255, 255, 255), rgb(227, 10, 23))");
    expect(el.className).toContain("h-[2px]");
    expect(el.className).toContain("animate-gradient");
  });

  it("falls back to the default line, thin and still when asked", () => {
    const { container } = renderHeader({ colors: null, flowing: false, thick: false });
    const el = lineEl(container);
    expect(el.style.backgroundImage).toBe("var(--grad-top)");
    expect(el.className).toContain("h-[1px]");
    expect(el.className).not.toContain("animate-gradient");
  });

  it("puts the timer between the folder and the settings", () => {
    const { container } = renderHeader({ colors: null, flowing: false, thick: false });
    const slot = container.querySelector("[data-timer-slot]")!;
    expect(slot.previousElementSibling?.querySelector(".lucide-folder-open")).toBeTruthy();
    expect(slot.nextElementSibling?.querySelector(".lucide-settings")).toBeTruthy();
  });
});
