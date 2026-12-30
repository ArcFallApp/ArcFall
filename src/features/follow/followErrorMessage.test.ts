import { describe, expect, it } from "vitest";
import { translations } from "../../i18n/translations";
import { followErrorMessage } from "./followErrorMessage";

const tr = (key: string) => (translations.turkish as Record<string, string>)[key] ?? key;
const en = (key: string) => (translations.english as Record<string, string>)[key] ?? key;

describe("followErrorMessage", () => {
  it("translates every follow refusal in both languages", () => {
    for (const raw of ["already followed", "limit", "not a channel"]) {
      for (const t of [tr, en]) {
        const text = followErrorMessage(raw, t);
        expect(text).not.toBe(raw);
        expect(text.startsWith("follow.errors.")).toBe(false);
      }
    }
  });

  it("uses the settings texts for folder refusals and keeps unknown texts", () => {
    expect(followErrorMessage("path_not_from_dialog_selection", tr)).toBe(tr("settings.errors.folderNotPicked"));
    expect(followErrorMessage(new Error("ERROR: something"), tr)).toBe("ERROR: something");
  });
});
