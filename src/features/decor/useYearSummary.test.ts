// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { ipc } from "../../lib/ipc";
import { useYearSummary } from "./useYearSummary";
import { useDecorMoments } from "./useDecorMoments";

const flush = () => act(async () => void (await Promise.resolve()));

describe("useYearSummary", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("a newly recorded download is read in the background, so the next open shows it at once", async () => {
    const get = vi.spyOn(ipc, "yearStatsGet").mockResolvedValue({ files: 1, bytes: 10 });
    const { result } = renderHook(({ open }) => useYearSummary(2026, open), { initialProps: { open: false } });
    await flush();
    expect(result.current).toEqual({ files: 1, bytes: 10 });
    get.mockResolvedValue({ files: 2, bytes: 20 });
    act(() => useDecorMoments.getState().yearStatsChanged());
    await flush();
    expect(result.current).toEqual({ files: 2, bytes: 20 });
  });
});
