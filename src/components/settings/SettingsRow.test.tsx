// @vitest-environment jsdom
// The row's labels: scope and level labels read as soft tinted pills, not boxes of colour.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SettingsRow } from "./SettingsRow";
import type { RowDef } from "../../features/settings/settingsModel";

afterEach(cleanup);

const row = (over: Partial<RowDef>): RowDef =>
  ({ id: "r", section: "app", level: 1, scope: "profile", kind: "toggle", titleKey: "T", descKey: "D", ...over }) as RowDef;

const t = (k: string) => k;

describe("SettingsRow labels", () => {
  it.each([
    [{ scope: "app" as const }, "settings.tag.allProfiles", "--tag-all"],
    [{ level: 2 as const }, "settings.tag.advanced", "--tag-advanced"],
    [{ level: 3 as const }, "settings.tag.expert", "--tag-expert"]
  ])("%o is a small tinted pill in its own colour", (over, key, colourVar) => {
    render(<SettingsRow row={row(over)} t={t} showFlag={false} />);
    const tag = screen.getByText(key);
    expect(tag.className).toContain("rounded-full");
    expect(tag.className).toContain("h-4");
    expect(tag.className).toContain("text-[9px]");
    expect(tag.style.color).toBe(`var(${colourVar})`);
    expect(tag.style.background).toContain("color-mix");
    expect(tag.style.boxShadow).toContain("inset");
  });

  it("the yt-dlp flag keeps its filled gradient, in the same pill shape", () => {
    render(<SettingsRow row={row({ flag: "--foo" })} t={t} showFlag />);
    const tag = screen.getByText("--foo");
    expect(tag.className).toContain("rounded-full");
    // jsdom drops a gradient made of var()s, so check it is not tinted instead.
    expect(tag.className).toContain("text-white");
    expect(tag.style.color).toBe("");
  });
});
