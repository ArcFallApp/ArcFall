import { describe, expect, it } from "vitest";
import { dict, t } from "./i18n";

describe("installer i18n", () => {
  it("has the same keys in tr and en", () => {
    expect(Object.keys(dict.tr).sort()).toEqual(Object.keys(dict.en).sort());
  });

  it("has no empty strings", () => {
    for (const lang of ["tr", "en"] as const) {
      for (const [key, value] of Object.entries(dict[lang])) {
        expect(value.trim(), `${lang}.${key}`).not.toBe("");
      }
    }
  });

  it("fills placeholders", () => {
    expect(t("en", "welcome.components", { mb: 268 })).toContain("268");
  });
});
