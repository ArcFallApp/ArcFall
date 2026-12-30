// @vitest-environment jsdom
// The main screen's Smart Mode chip: which rule a typed link would use (Rust answers).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const ipcMock = vi.hoisted(() => ({ matchUrlRule: vi.fn() }));
vi.mock("../../lib/ipc", () => ({ ipc: ipcMock }));

const { useSmartMatch } = await import("./useSmartMatch");
const { useSettingsStore } = await import("../settings/useSettingsStore");

const music = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "m", profileName: "Müzik" };
const setSmart = (smartMode: boolean) =>
  useSettingsStore.setState({ view: { app: { smartMode }, urlRules: [], profiles: [] } as any });

describe("useSmartMatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    ipcMock.matchUrlRule.mockReset();
  });

  it("no_call_when_switch_off", async () => {
    setSmart(false);
    const { result } = renderHook(() => useSmartMatch("https://soundcloud.com/a"));
    await act(async () => vi.advanceTimersByTime(500));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(result.current.match).toBeNull();
  });

  it("debounced_match_sets_chip", async () => {
    setSmart(true);
    ipcMock.matchUrlRule.mockResolvedValue(music);
    const { result } = renderHook(() => useSmartMatch("https://soundcloud.com/a"));
    await act(async () => vi.advanceTimersByTime(100));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(60));
    expect(ipcMock.matchUrlRule).toHaveBeenCalledWith({ url: "https://soundcloud.com/a", ignoreSwitch: false });
    expect(result.current.match).toEqual(music);
  });

  it("skip_resets_when_url_changes", async () => {
    setSmart(true);
    ipcMock.matchUrlRule.mockResolvedValue(music);
    const { result, rerender } = renderHook(({ url }) => useSmartMatch(url), { initialProps: { url: "https://soundcloud.com/a" } });
    await act(async () => vi.advanceTimersByTime(200));
    act(() => result.current.toggleSkip());
    expect(result.current.skipped).toBe(true);
    rerender({ url: "https://soundcloud.com/b" });
    expect(result.current.skipped).toBe(false);
  });

  it("an answer for the previous link is not shown for a new one", async () => {
    setSmart(true);
    ipcMock.matchUrlRule.mockResolvedValueOnce(music).mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(({ url }) => useSmartMatch(url), { initialProps: { url: "https://soundcloud.com/a" } });
    await act(async () => vi.advanceTimersByTime(200));
    expect(result.current.match).toEqual(music);
    rerender({ url: "https://youtube.com/watch?v=x" });
    // Until Rust answers for the new link, the bar must not act on the old rule's profile.
    expect(result.current.match).toBeNull();
    await act(async () => vi.advanceTimersByTime(200));
    expect(result.current.match).toBeNull();
  });

  it("stale_response_is_ignored", async () => {
    setSmart(true);
    let answerOld: (v: unknown) => void = () => {};
    ipcMock.matchUrlRule
      .mockImplementationOnce(() => new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(({ url }) => useSmartMatch(url), { initialProps: { url: "https://soundcloud.com/a" } });
    await act(async () => vi.advanceTimersByTime(200));
    rerender({ url: "https://example.com/v" });
    await act(async () => vi.advanceTimersByTime(200));
    await act(async () => answerOld(music));
    expect(result.current.match).toBeNull();
  });

  it("an empty link gives no chip and no call", async () => {
    setSmart(true);
    const { result } = renderHook(() => useSmartMatch("   "));
    await act(async () => vi.advanceTimersByTime(500));
    expect(ipcMock.matchUrlRule).not.toHaveBeenCalled();
    expect(result.current.match).toBeNull();
  });
});
