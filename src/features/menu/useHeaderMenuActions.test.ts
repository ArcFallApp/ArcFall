// @vitest-environment jsdom
// "Resume all" leaves the downloads the start schedule paused waiting for their window.
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { DownloadItem } from "../../types";

const ipcMock = vi.hoisted(() => ({ resumeDownload: vi.fn(async () => true) }));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

import { useHeaderMenuActions } from "./useHeaderMenuActions";
import { useStartScheduleStore } from "../startSchedule/useStartScheduleStore";

describe("resume all", () => {
  it("skips schedule-paused downloads", async () => {
    useStartScheduleStore.setState({
      gate: { open: false, opensAtMs: null, startNow: [], schedulePaused: ["night"] }
    });
    const items = [
      { id: "mine", status: "paused", paused: true },
      { id: "night", status: "paused", paused: true }
    ] as unknown as DownloadItem[];
    const { result } = renderHook(() =>
      useHeaderMenuActions({
        items,
        outputDir: "",
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        upsertItem: vi.fn(),
        notify: vi.fn(),
        pushNotification: vi.fn(),
        setOpenMenu: vi.fn(),
        setLanguage: vi.fn(),
        handleRestartErrors: vi.fn(async () => {}),
        t: (k: string) => k
      })
    );
    await act(async () => {
      result.current.handleMenuItemSelect("resume-all-downloads");
    });
    expect(ipcMock.resumeDownload).toHaveBeenCalledTimes(1);
    expect(ipcMock.resumeDownload).toHaveBeenCalledWith({ id: "mine" });
  });
});

describe("help menu", () => {
  it("Project Page opens the repository in the browser", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const setOpenMenu = vi.fn();
    const { result } = renderHook(() =>
      useHeaderMenuActions({
        items: [],
        outputDir: "",
        removeItem: vi.fn(),
        ignoredIds: { current: new Set<string>() },
        upsertItem: vi.fn(),
        notify: vi.fn(),
        pushNotification: vi.fn(),
        setOpenMenu,
        setLanguage: vi.fn(),
        handleRestartErrors: vi.fn(async () => {}),
        t: (k: string) => k
      })
    );
    act(() => result.current.handleMenuItemSelect("project-page"));
    expect(open).toHaveBeenCalledWith("https://github.com/ArcFallApp/ArcFall", "_blank");
    expect(setOpenMenu).toHaveBeenCalledWith(null);
    open.mockRestore();
  });
});
