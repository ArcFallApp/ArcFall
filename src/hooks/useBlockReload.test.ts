// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useBlockReload } from "./useBlockReload";

const key = (init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });
  document.body.dispatchEvent(e);
  return e.defaultPrevented;
};
const menuOn = (el: Element) => {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("useBlockReload", () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  it("F5, Ctrl+F5 and Ctrl+R (also with Shift) do not reload", () => {
    renderHook(() => useBlockReload(true));
    expect(key({ key: "F5" })).toBe(true);
    expect(key({ key: "F5", ctrlKey: true })).toBe(true);
    expect(key({ key: "r", ctrlKey: true })).toBe(true);
    expect(key({ key: "R", ctrlKey: true, shiftKey: true })).toBe(true);
  });

  it("a plain r is typed as usual", () => {
    renderHook(() => useBlockReload(true));
    expect(key({ key: "r" })).toBe(false);
  });

  it("the page menu is gone on a plain area", () => {
    renderHook(() => useBlockReload(true));
    const div = document.body.appendChild(document.createElement("div"));
    expect(menuOn(div)).toBe(true);
  });

  it("an input keeps its menu (paste must work)", () => {
    renderHook(() => useBlockReload(true));
    document.body.innerHTML =
      '<input id="i"/><textarea id="t"></textarea><div contenteditable="true"><span id="s">x</span></div>';
    expect(menuOn(document.getElementById("i")!)).toBe(false);
    expect(menuOn(document.getElementById("t")!)).toBe(false);
    expect(menuOn(document.getElementById("s")!)).toBe(false);
  });

  it("off (dev build): nothing is blocked", () => {
    renderHook(() => useBlockReload(false));
    expect(key({ key: "F5" })).toBe(false);
    expect(key({ key: "r", ctrlKey: true })).toBe(false);
    expect(menuOn(document.body.appendChild(document.createElement("div")))).toBe(false);
  });
});
