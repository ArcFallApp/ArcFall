// The browser stand-in (no ArcFall app) refuses rules the way Rust does, with Rust's texts.
import { describe, expect, it } from "vitest";
import type { UrlRule } from "./types";
import { browserRuleError } from "./browserRules";

const rule = (id: string, pattern: string, kind: UrlRule["kind"] = "contains"): UrlRule => ({
  id,
  label: "",
  pattern,
  kind,
  profileId: "default",
  enabled: true
});
const profiles = [{ id: "default" }];
const ok = { label: "", pattern: "x.com", kind: "contains" as const, profileId: "default" };

describe("browserRuleError", () => {
  it("checks the texts, the profile and duplicates like Rust", () => {
    expect(browserRuleError([], profiles, ok)).toBeNull();
    expect(browserRuleError([], profiles, { ...ok, pattern: "  " })).toBe("The pattern is empty.");
    expect(browserRuleError([], profiles, { ...ok, pattern: "x".repeat(301) })).toBe("The pattern is too long.");
    expect(browserRuleError([], profiles, { ...ok, label: "x".repeat(61) })).toBe("The label is too long.");
    expect(browserRuleError([], profiles, { ...ok, profileId: "gone" })).toBe("profile not found");
    expect(browserRuleError([], profiles, { ...ok, profileId: "gone" }, { checkProfile: false })).toBeNull();
    expect(browserRuleError([], profiles, { ...ok, kind: "regex", pattern: "(" })).toBe("This is not a valid regular expression.");
    expect(browserRuleError([rule("a", "X.COM")], profiles, ok)).toBe("This pattern is already in the list.");
    // The rule being edited is not its own duplicate; regex case matters.
    expect(browserRuleError([rule("a", "X.COM")], profiles, ok, { exceptId: "a" })).toBeNull();
    expect(browserRuleError([rule("a", "\\d", "regex")], profiles, { ...ok, kind: "regex", pattern: "\\D" })).toBeNull();
  });

  it("refuses a 101st rule when adding", () => {
    const full = Array.from({ length: 100 }, (_, n) => rule(`r${n}`, `s${n}.com`));
    expect(browserRuleError(full, profiles, ok, { adding: true })).toBe("There can be at most 100 rules; delete one first.");
    expect(browserRuleError(full, profiles, { ...ok, pattern: "s0.com" }, { exceptId: "r0" })).toBeNull();
  });
});
