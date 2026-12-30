import { expect, it } from "vitest";
import { findSizForms } from "@app/i18n/toneCheck";
import { dict } from "./i18n";

it("Turkish installer strings speak with sen", () => {
  const offenders = Object.entries(dict.tr)
    .map(([key, text]) => [key, findSizForms(text)] as const)
    .filter(([, words]) => words.length > 0)
    .map(([key, words]) => `${key}: ${words.join(", ")}`);
  expect(offenders).toEqual([]);
});
