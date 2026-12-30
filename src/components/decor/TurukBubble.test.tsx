// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmptyHero } from "../app/EmptyHero";
import { TurukBubble } from "./TurukBubble";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useMenuStore } from "../../store/useMenu";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const turuk = () => screen.getByAltText("Türük") as HTMLImageElement;
const wrapper = () => turuk().closest("[data-turuk]") as HTMLElement;
const bubble = () => document.querySelector("[data-turuk-bubble]") as HTMLElement | null;

describe("Türük on special days", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useMenuStore.setState({ language: "turkish" });
    setApp({ decorations: true, reduceMotion: true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
  });

  it("names 18 March on hover and hides again on leave", () => {
    vi.setSystemTime(new Date(2026, 2, 18, 12));
    render(<EmptyHero version="1.1.0" />);
    expect(bubble()?.dataset.open).toBe("false");
    fireEvent.mouseEnter(wrapper());
    expect(bubble()?.dataset.open).toBe("true");
    expect(bubble()?.textContent).toContain("18 Mart Şehitleri Anma Günü ve Çanakkale Deniz Zaferi");
    expect(bubble()?.textContent).toContain("18 Mart 1915 · 111. yıl");
    expect(bubble()?.className).toContain("pointer-events-none");
    fireEvent.mouseLeave(wrapper());
    expect(bubble()?.dataset.open).toBe("false");
  });

  it("is grey all day on 10 November, counting the years", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    render(<EmptyHero version="1.1.0" />);
    expect(turuk().style.filter).toBe("grayscale(1) brightness(2.1) contrast(1.1)");
    fireEvent.mouseEnter(wrapper());
    expect(bubble()?.textContent).toContain("Ebediyete intikalinin 88. yılı");
  });

  it("Türük is described by its bubble, for screen readers", () => {
    vi.setSystemTime(new Date(2026, 2, 18, 12));
    render(<EmptyHero version="1.1.0" />);
    const id = turuk().getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toBe(bubble());
    expect(bubble()?.getAttribute("role")).toBe("tooltip");
  });

  it("has no bubble and no filter on an ordinary day", () => {
    vi.setSystemTime(new Date(2026, 10, 12, 12));
    render(<EmptyHero version="1.1.0" />);
    expect(turuk().hasAttribute("aria-describedby")).toBe(false);
    fireEvent.mouseEnter(wrapper());
    expect(bubble()).toBeNull();
    expect(turuk().style.filter).toBe("");
  });

  it("decorations off: 10 November shows plain Türük", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    setApp({ decorations: false, reduceMotion: false });
    render(<EmptyHero version="1.1.0" />);
    fireEvent.mouseEnter(wrapper());
    expect(bubble()).toBeNull();
    expect(turuk().style.filter).toBe("");
  });
});

describe("TurukBubble third line", () => {
  afterEach(() => cleanup());
  it("shows the extra line in firuze when given", () => {
    render(<TurukBubble id="b" name="N" sub="S" open extra="2026’da ArcFall ile 3 dosya indirdin" />);
    const line = screen.getByText("2026’da ArcFall ile 3 dosya indirdin");
    expect(line.style.color).toBe("rgb(26, 125, 147)");
    expect(line.style.borderTop).toContain("1px solid");
  });
  it("has no third line without it", () => {
    render(<TurukBubble id="b" name="N" sub="S" open />);
    expect(document.querySelector("[data-turuk-bubble]")!.children.length).toBe(2);
  });
});
