// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({
  ipc: { setStoredPreferences: vi.fn(() => Promise.resolve()) }
}));

const { useWhatsNewStore } = await import("../whatsNew/useWhatsNewStore");
const { useAppUpdateStore } = await import("./useAppUpdateStore");
const { useDependencyStore } = await import("../dependencies/useDependencyStore");
const { useAppUpdateStartup } = await import("./useAppUpdateStartup");

const runStartup = vi.fn(async () => {});

describe("useAppUpdateStartup", () => {
  afterEach(cleanup);

  beforeEach(() => {
    runStartup.mockClear();
    useAppUpdateStore.setState({ runStartup });
    useDependencyStore.setState({ startupDecided: true, dialogOpen: false });
  });

  it("update_modal_waits_for_whats_new", () => {
    useWhatsNewStore.setState({ startupDone: false, open: false });
    renderHook(() => useAppUpdateStartup());
    expect(runStartup).not.toHaveBeenCalled();

    act(() => useWhatsNewStore.setState({ startupDone: true, open: true, fromStartup: false }));
    expect(runStartup).not.toHaveBeenCalled();

    act(() => useWhatsNewStore.getState().close());
    expect(runStartup).toHaveBeenCalledTimes(1);
  });

  it("runs at once when What's new had nothing to show", () => {
    useWhatsNewStore.setState({ startupDone: true, open: false });
    renderHook(() => useAppUpdateStartup());
    expect(runStartup).toHaveBeenCalledTimes(1);
  });

  it("waits for the start-up dependency decision", () => {
    useWhatsNewStore.setState({ startupDone: true, open: false });
    useDependencyStore.setState({ startupDecided: false, dialogOpen: false });
    renderHook(() => useAppUpdateStartup());
    expect(runStartup).not.toHaveBeenCalled();

    act(() => useDependencyStore.setState({ startupDecided: true }));
    expect(runStartup).toHaveBeenCalledTimes(1);
  });

  it("waits while the dependency dialog is open", () => {
    useWhatsNewStore.setState({ startupDone: true, open: false });
    useDependencyStore.setState({ startupDecided: true, dialogOpen: true });
    renderHook(() => useAppUpdateStartup());
    expect(runStartup).not.toHaveBeenCalled();

    act(() => useDependencyStore.setState({ dialogOpen: false }));
    expect(runStartup).toHaveBeenCalledTimes(1);
  });
});
