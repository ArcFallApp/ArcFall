// @vitest-environment node
// Every endless CSS animation stops both for Windows' "Show animations" off
// (prefers-reduced-motion) and for the app's own Reduce motion setting (.reduce-motion on <html>).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../index.css"), "utf8");

// Selectors of the rules whose animation repeats forever.
const endless = [...css.matchAll(/([^{}]+)\{[^{}]*animation:[^;]*infinite[^{}]*\}/g)]
  .map((m) => m[1].trim())
  .filter((sel) => !sel.startsWith("@"));

const mediaBlock = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)?.join("\n") ?? "";

describe("reduce motion guard", () => {
  it("finds the endless animations", () => {
    expect(endless.length).toBeGreaterThanOrEqual(5);
  });

  it.each(endless)("%s stops for the app's Reduce motion setting", (sel) => {
    expect(css).toContain(`:root.reduce-motion ${sel}`);
  });

  it.each(endless)("%s stops for Windows' reduced motion", (sel) => {
    expect(mediaBlock).toContain(sel);
  });
});
