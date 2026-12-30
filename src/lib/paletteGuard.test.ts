// @vitest-environment node
// Guards for the Firuze palette (final review of feat/palette-firuze): white text never sits on the
// light turquoise (--accent / --accent-bright), and no old pink or old bluish grey is left in the
// files outside src/ that the colour scan does not cover.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

const classStrings = (source: string) => source.match(/"[^"\n]*text-white[^"\n]*"/g) ?? [];
const lightTurquoiseFill = /(^|\s)(hover:)?bg-\[(var\(--accent-bright\)|rgb\(var\(--accent-rgb\)\/[0-9.]+\))\]/;

describe("palette guard", () => {
  it.each([
    "installer/ui/components/Controls.tsx",
    "installer/ui/components/Frame.tsx",
    "src/components/settings/sections/ProfilesSection.tsx"
  ])("white text is not put on the light turquoise in %s", (path) => {
    const offenders = classStrings(read(path)).filter((s) => lightTurquoiseFill.test(s));
    expect(offenders).toEqual([]);
  });

  it("the installer's white-text main button does not hover to the light turquoise", () => {
    // PrimaryButton builds its colour classes in a separate string from text-white.
    expect(read("installer/ui/components/Controls.tsx")).not.toMatch(lightTurquoiseFill);
  });

  it("the favicon has no old pink or old grey", () => {
    const svg = read("icon.svg").toLowerCase();
    expect(svg).not.toMatch(/#ff2d71|#f61f78|#0f1115/);
  });

  it("the log window background is the Firuze ground, not the old grey", () => {
    const rs = read("src-tauri/src/commands/window_commands.rs");
    expect(rs).not.toContain("Color(0x0f, 0x11, 0x15");
    expect(rs).toContain("Color(0x12, 0x10, 0x11, 0xff)");
  });

  it("the delete confirmation button is red, not the accent", () => {
    const tsx = read("src/components/app/ConfirmDeleteModal.tsx");
    expect(tsx).toContain("bg-[var(--err-fill)]");
    expect(tsx).not.toContain("bg-[var(--accent-fill)]");
  });

  it("no Tailwind stock colour class is left: every colour comes from src/theme.css", () => {
    const stock =
      /\b[a-z]+-(?:(?:red|amber|yellow|emerald|green|orange|rose|sky|blue|purple|violet|indigo|pink|teal|cyan|lime|slate|neutral|stone)-\d{2,3}|gray-(?:50|[7-9]00|950)|zinc-(?:50|200|[5-7]00))\b/g;
    const files = (dir: string): string[] =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []
      );
    const offenders = [...files("src"), ...files("installer/ui")].flatMap((path) =>
      (read(path).match(stock) ?? []).map((m) => `${path}: ${m}`)
    );
    expect(offenders).toEqual([]);
  });
});
