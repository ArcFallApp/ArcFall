// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({
  ipc: { scanDependencies: vi.fn(() => Promise.resolve({ tools: [] })) }
}));

const { useDependencyStore } = await import("./useDependencyStore");
const { useDependencyBootstrap } = await import("./useDependencyBootstrap");

const params = { clipboardPromptOpen: false, pushNotification: () => {}, t: (k: string) => k };

describe("useDependencyBootstrap", () => {
  afterEach(cleanup);

  it("marks the start-up decision once scan and dismissals are in", async () => {
    useDependencyStore.setState({ scan: null, dismissedLoaded: false, startupDecided: false, dialogOpen: false });
    renderHook(() => useDependencyBootstrap(params));
    await waitFor(() => expect(useDependencyStore.getState().scan).not.toBeNull());
    expect(useDependencyStore.getState().startupDecided).toBe(false);

    useDependencyStore.getState().loadDismissed([]);
    await waitFor(() => expect(useDependencyStore.getState().startupDecided).toBe(true));
    expect(useDependencyStore.getState().dialogOpen).toBe(false);
  });
});
