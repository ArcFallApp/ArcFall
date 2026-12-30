// @vitest-environment jsdom
// Which UI preferences are written back to the store.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const ipcMock = vi.hoisted(() => ({
  getStoredPreferences: vi.fn(),
  setStoredPreferences: vi.fn()
}));
vi.mock("../lib/ipc", () => ({ ipc: ipcMock }));

const { usePreferencePersistence } = await import("./usePreferencePersistence");

describe("usePreferencePersistence", () => {
  afterEach(() => {
    cleanup();
    Object.values(ipcMock).forEach(fn => fn.mockReset());
  });

  it("writes the sort order and nothing about Smart Mode (it lives in the app settings now)", async () => {
    ipcMock.getStoredPreferences.mockResolvedValue({ sortAscending: true, smartMode: true });
    ipcMock.setStoredPreferences.mockResolvedValue({});
    const setField = vi.fn();
    const { rerender } = renderHook(({ asc }) => usePreferencePersistence({ sortAscending: asc }, setField), {
      initialProps: { asc: true }
    });
    await waitFor(() => expect(ipcMock.getStoredPreferences).toHaveBeenCalled());
    await Promise.resolve();
    rerender({ asc: false });
    await waitFor(() => expect(ipcMock.setStoredPreferences).toHaveBeenCalled());
    expect(ipcMock.setStoredPreferences).toHaveBeenLastCalledWith({ sortAscending: false });
    expect(setField).not.toHaveBeenCalledWith("smartMode", expect.anything());
  });
});
