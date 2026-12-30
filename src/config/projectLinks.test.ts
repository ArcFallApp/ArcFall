import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROJECT_LINKS } from "./projectLinks";

describe("project links", () => {
  it("every link is on the app's exact-match allowlist, or the app would not open it", () => {
    const rust = readFileSync("src-tauri/src/security/external_link_policy.rs", "utf8");
    const list = rust.match(/APP_PROJECT_URLS: \[&str; \d+\] = \[([\s\S]*?)\];/)?.[1] ?? "";
    const allowed = [...list.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    expect(allowed.sort()).toEqual(Object.values(PROJECT_LINKS).sort());
  });
});
