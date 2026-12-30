// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const getLogs = vi.hoisted(() => vi.fn(async (_p: { id: string }) => ({ lines: ["[download] 10%"] as string[] })));
vi.mock("../lib/ipc", () => ({ ipc: { getLogs } }));

import { useSeedLogs } from "./useSeedLogs";
import { useDownloads } from "../store/useDownloads";

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("useSeedLogs", () => {
  afterEach(() => {
    cleanup();
    getLogs.mockClear();
    useDownloads.setState({ items: [], logs: {} });
  });

  it("a card with no log on this page (restored after a reload) reads it from Rust", async () => {
    renderHook(() => useSeedLogs("c1", false));
    await settle();
    expect(getLogs).toHaveBeenCalledWith({ id: "c1" });
    expect(useDownloads.getState().logs.c1).toEqual(["[download] 10%"]);
  });

  it("a card that already has its log does not ask", async () => {
    renderHook(() => useSeedLogs("c1", true));
    await settle();
    expect(getLogs).not.toHaveBeenCalled();
  });

  it("no card selected asks nothing", async () => {
    renderHook(() => useSeedLogs(undefined, false));
    await settle();
    expect(getLogs).not.toHaveBeenCalled();
  });

  it("a failing read leaves the log empty", async () => {
    getLogs.mockRejectedValueOnce(new Error("no bridge"));
    renderHook(() => useSeedLogs("c1", false));
    await settle();
    expect(useDownloads.getState().logs.c1).toBeUndefined();
  });
});
