// The ask button's modes and the queue of links waiting for the format window.
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ app: { askFormatAlways: false, askPartsAlways: false }, updateApp: vi.fn() }));
vi.mock("../settings/useSettingsStore", () => ({
  useSettingsStore: { getState: () => ({ view: { app: settings.app }, updateApp: settings.updateApp }) },
  selectApp: (s: any) => s.view?.app ?? null
}));

import { currentAskMode, currentPartsMode, useAskFormat } from "./useAskFormat";

const req = (url: string) => ({ url, profileId: "p", steps: { parts: false, format: true } });

beforeEach(() => {
  useAskFormat.setState({ once: false, partsOnce: false, queue: [], cardMade: false });
  settings.app.askFormatAlways = false;
  settings.app.askPartsAlways = false;
  settings.updateApp.mockReset().mockResolvedValue(true);
});

describe("useAskFormat", () => {
  it("once_mode_asks_every_link_sent_while_on", () => {
    const s = useAskFormat.getState();
    s.press(false);
    expect(currentAskMode()).toBe("once");
    s.enqueue(req("a"));
    s.enqueue(req("b"));
    useAskFormat.getState().finishCurrent(true);
    // the second link was sent while once was on: still asked
    expect(useAskFormat.getState().once).toBe(true);
    expect(useAskFormat.getState().queue).toEqual([req("b")]);
    useAskFormat.getState().finishCurrent(false);
    expect(useAskFormat.getState().once).toBe(false);
    expect(currentAskMode()).toBe("off");
  });

  it("cancel_keeps_once", () => {
    useAskFormat.getState().press(false);
    useAskFormat.getState().enqueue(req("a"));
    useAskFormat.getState().finishCurrent(false);
    expect(useAskFormat.getState().once).toBe(true);
    expect(useAskFormat.getState().cardMade).toBe(false);
  });

  it("button states: click off→once→off; Shift+click off→always, once→always, always→off", () => {
    const press = (shift: boolean) => useAskFormat.getState().press(shift);
    press(false);
    expect(currentAskMode()).toBe("once");
    press(false);
    expect(currentAskMode()).toBe("off");
    press(true);
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askFormatAlways: true });
    press(false);
    press(true); // from once
    expect(useAskFormat.getState().once).toBe(false);
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askFormatAlways: true });
    settings.app.askFormatAlways = true;
    expect(currentAskMode()).toBe("always");
    settings.updateApp.mockClear();
    press(true);
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askFormatAlways: false });
    press(false); // a plain click also turns always off
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askFormatAlways: false });
    expect(useAskFormat.getState().once).toBe(false);
  });

  it("pressParts: click off→once→off, shift toggles always", () => {
    const press = (shift: boolean) => useAskFormat.getState().pressParts(shift);
    press(false);
    expect(currentPartsMode()).toBe("once");
    expect(currentAskMode()).toBe("off");
    press(false);
    expect(currentPartsMode()).toBe("off");
    press(false);
    press(true);
    expect(useAskFormat.getState().partsOnce).toBe(false);
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askPartsAlways: true });
    settings.app.askPartsAlways = true;
    expect(currentPartsMode()).toBe("always");
    press(false);
    expect(settings.updateApp).toHaveBeenLastCalledWith({ askPartsAlways: false });
  });

  it("a card made turns both onces off when the queue empties", () => {
    useAskFormat.getState().press(false);
    useAskFormat.getState().pressParts(false);
    useAskFormat.getState().enqueue(req("a"));
    useAskFormat.getState().enqueue(req("b"));
    useAskFormat.getState().finishCurrent(true);
    expect(useAskFormat.getState().partsOnce).toBe(true);
    useAskFormat.getState().finishCurrent(false);
    expect(useAskFormat.getState().once).toBe(false);
    expect(useAskFormat.getState().partsOnce).toBe(false);

    useAskFormat.getState().pressParts(false);
    useAskFormat.getState().noteCardMade();
    expect(useAskFormat.getState().partsOnce).toBe(false);
  });

  it("advance marks the head's parts step done and keeps its place", () => {
    useAskFormat.getState().enqueue(req("a"));
    useAskFormat.getState().enqueue(req("b"));
    const before = useAskFormat.getState().queue;
    const sections = { items: [{ start: 1, end: 2 }], exact: false };
    useAskFormat.getState().advance({ sections });
    const after = useAskFormat.getState().queue;
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]).toEqual({ ...req("a"), sections, partsDone: true });
    expect(after[1]).toBe(before[1]);
  });

  it("always never turns itself off", () => {
    settings.app.askFormatAlways = true;
    useAskFormat.getState().enqueue(req("a"));
    useAskFormat.getState().finishCurrent(true);
    expect(currentAskMode()).toBe("always");
    expect(settings.updateApp).not.toHaveBeenCalled();
  });
});
