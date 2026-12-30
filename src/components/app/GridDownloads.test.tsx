// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { GridDownloads } from "./GridDownloads";
import { useMenuStore } from "../../store/useMenu";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import type { DownloadItem } from "../../types";

const card = (status: DownloadItem["status"]): DownloadItem => ({
  id: "d1",
  url: "https://example.com/v",
  status,
  format: "mp4",
  quality: "1080p",
  title: "Clip",
  percent: status === "completed" ? 100 : 97
});

describe("GridDownloads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    useMenuStore.setState({ language: "english" });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useSettingsStore.setState({ view: null });
  });

  const finish = (decorations: boolean) => {
    useSettingsStore.setState({ view: { app: { decorations, reduceMotion: false }, profiles: [] } as any });
    const { container, rerender } = render(
      <GridDownloads items={[card("downloading")]} onCancel={() => {}} onRestart={() => {}} onTogglePause={() => {}} />
    );
    rerender(
      <GridDownloads items={[card("completed")]} onCancel={() => {}} onRestart={() => {}} onTogglePause={() => {}} />
    );
    act(() => void vi.advanceTimersByTime(250));
    return container.querySelector("[data-card-glow]");
  };

  it("hands the day to its cards: a card finishing in the grid lights up", () => {
    expect(finish(true)).not.toBeNull();
  });

  it("decorations off: it does not", () => {
    expect(finish(false)).toBeNull();
  });
});
