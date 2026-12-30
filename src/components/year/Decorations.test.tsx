// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("./Snowfall", () => ({ Snowfall: () => <div data-testid="snowfall" /> }));
import { Decorations } from "./Decorations";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useMenuStore } from "../../store/useMenu";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });

describe("Decorations by day", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // jsdom has no 2D canvas.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
  });

  it("10 November has no snow and no snowman", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByText("⛄")).toBeNull();
  });

  it("a winter day has both", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).not.toBeNull();
    expect(screen.queryByText("⛄")).not.toBeNull();
  });

  it("a summer day has neither", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByText("⛄")).toBeNull();
  });

  it("snowfall off: no falling snow and no snowman, even with Türük's snow on", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false, decorSnowfall: false, decorTurukSnow: true });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByText("⛄")).toBeNull();
  });

  it("Türük's snow off leaves the snowfall and the snowman", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false, decorTurukSnow: false });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).not.toBeNull();
    expect(screen.queryByText("⛄")).not.toBeNull();
  });

  it("decorations off shows neither", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: false, reduceMotion: false });
    render(<Decorations />);
    expect(screen.queryByTestId("snowfall")).toBeNull();
    expect(screen.queryByText("⛄")).toBeNull();
  });

  const landers = () => document.querySelector("[data-winter-landers]");

  it("winter with motion has the flakes that can land", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<Decorations />);
    const c = landers() as HTMLElement | null;
    expect(c).not.toBeNull();
    expect(c!.className).toContain("pointer-events-none");
    expect(c!.getAttribute("aria-hidden")).toBe("true");
  });

  it("reduce motion has no landing flakes", () => {
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    setApp({ decorations: true, reduceMotion: true });
    render(<Decorations />);
    expect(landers()).toBeNull();
  });

  it("summer has no landing flakes", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    setApp({ decorations: true, reduceMotion: false });
    render(<Decorations />);
    expect(landers()).toBeNull();
  });
});

describe("the snowman on New Year's days", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setApp(null);
  });

  it("31 December: always the New Year wish", () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12));
    setApp({ decorations: true, reduceMotion: true });
    render(<Decorations />);
    fireEvent.mouseEnter(screen.getByText("⛄").parentElement!);
    expect(screen.getByText("Mutlu yıllar! 2027 bol indirmeli geçsin 🎉")).not.toBeNull();
  });

  it("another winter day: one of the usual messages", () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12));
    setApp({ decorations: true, reduceMotion: true });
    render(<Decorations />);
    fireEvent.mouseEnter(screen.getByText("⛄").parentElement!);
    expect(screen.queryByText(/bol indirmeli/)).toBeNull();
    expect(screen.getByText(/./, { selector: ".bg-white" })).not.toBeNull();
  });
});
