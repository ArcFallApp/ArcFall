import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReleaseNotes } from "./whatsNewModel";

const setStoredPreferences = vi.fn((_patch: unknown) => Promise.resolve({}));
vi.mock("../../lib/ipc", () => ({ ipc: { setStoredPreferences: (p: unknown) => setStoredPreferences(p) } }));

const note = (version: string): ReleaseNotes => ({
  version,
  date: "2026-12-22",
  tr: { title: "t", intro: "i", highlights: [{ icon: "star", title: "a", text: "b" }], fixes: [] },
  en: { title: "t", intro: "i", highlights: [{ icon: "star", title: "a", text: "b" }], fixes: [] }
});
vi.mock("./releaseNotes", () => ({ loadReleaseNotes: () => [note("1.0.0"), note("1.1.0")] }));

const { useWhatsNewStore } = await import("./useWhatsNewStore");
const initial = useWhatsNewStore.getState();
const versions = () => useWhatsNewStore.getState().shown.map(n => n.version);

describe("useWhatsNewStore", () => {
  beforeEach(() => {
    setStoredPreferences.mockClear();
    useWhatsNewStore.setState(initial, true);
  });

  it("decides nothing before the stored preferences are loaded", () => {
    useWhatsNewStore.getState().runStartup("1.1.0");
    expect(useWhatsNewStore.getState().open).toBe(false);
    expect(setStoredPreferences).not.toHaveBeenCalled();
  });

  it("first install: stays closed, remembers the current version", () => {
    useWhatsNewStore.getState().loadSeen(null);
    useWhatsNewStore.getState().runStartup("1.1.0");
    expect(useWhatsNewStore.getState().open).toBe(false);
    expect(setStoredPreferences).toHaveBeenCalledTimes(1);
    expect(setStoredPreferences).toHaveBeenCalledWith({ whatsNewSeen: "1.1.0" });
  });

  it("after an update: opens with the new notes, remembers them on close", () => {
    useWhatsNewStore.getState().loadSeen("1.0.0");
    useWhatsNewStore.getState().runStartup("1.1.0");
    expect(useWhatsNewStore.getState().open).toBe(true);
    expect(versions()).toEqual(["1.1.0"]);
    expect(setStoredPreferences).not.toHaveBeenCalled();
    useWhatsNewStore.getState().close();
    expect(setStoredPreferences).toHaveBeenCalledWith({ whatsNewSeen: "1.1.0" });
    expect(useWhatsNewStore.getState().open).toBe(false);
  });

  it("decides only once", () => {
    useWhatsNewStore.getState().loadSeen("1.0.0");
    useWhatsNewStore.getState().runStartup("1.1.0");
    useWhatsNewStore.getState().close();
    setStoredPreferences.mockClear();
    useWhatsNewStore.getState().runStartup("1.1.0");
    expect(useWhatsNewStore.getState().open).toBe(false);
    expect(setStoredPreferences).not.toHaveBeenCalled();
  });

  it("opened from the menu: all notes up to now, closing writes nothing", () => {
    useWhatsNewStore.getState().loadSeen("1.1.0");
    useWhatsNewStore.getState().runStartup("1.1.0");
    useWhatsNewStore.getState().openAll();
    expect(versions()).toEqual(["1.1.0", "1.0.0"]);
    useWhatsNewStore.getState().close();
    expect(setStoredPreferences).not.toHaveBeenCalled();
  });

  it("ignores a version that is not plain major.minor.patch (dev build)", () => {
    useWhatsNewStore.getState().loadSeen(null);
    useWhatsNewStore.getState().runStartup("0.0.0-dev");
    expect(setStoredPreferences).not.toHaveBeenCalled();
    expect(useWhatsNewStore.getState().open).toBe(false);
  });

  it("hasUnseen only after an update whose notes were not seen", () => {
    useWhatsNewStore.setState({ seen: "1.0.0", appVersion: "1.1.0" });
    expect(useWhatsNewStore.getState().hasUnseen()).toBe(true);
    useWhatsNewStore.setState({ seen: "1.1.0" });
    expect(useWhatsNewStore.getState().hasUnseen()).toBe(false);
    useWhatsNewStore.setState({ seen: null });
    expect(useWhatsNewStore.getState().hasUnseen()).toBe(false);
  });
});
