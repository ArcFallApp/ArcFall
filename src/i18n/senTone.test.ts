import { describe, expect, it } from "vitest";
import { translations } from "./translations";
import { findSizForms, TONE_EXEMPT_KEY } from "./toneCheck";

// {ek} is a Turkish-only suffix slot ("2026'ya"); English has no such slot.
// %(alan)s and --ad=değer are translated on purpose, so only their shape
// (%()s, %%, --, --=) has to match English.
const placeholders = (text: string) => [
  ...[...new Set(text.match(/\{[^}]+\}/g) ?? [])]
    .filter((p) => p !== "{ek}")
    .sort(),
  ...(text.match(/%\([^)]+\)[a-z]|%%|--\p{L}[\p{L}-]*(=\S)?/gu) ?? [])
    .map((m) =>
      m.startsWith("%(")
        ? "%()s"
        : m.startsWith("--")
          ? m.includes("=") ? "--=" : "--"
          : m,
    )
    .sort(),
];

describe("placeholders", () => {
  it("sees yt-dlp fields, %% and --options by their shape", () => {
    expect(placeholders("%(alan)s, %% ve --ad ya da --ad=değer")).toEqual(
      placeholders("%(field)s, %% and --name or --name=value"),
    );
    for (const broken of [
      "%(alan) ve %% ve --ad ya da --ad=değer",
      "%(alan)s ve % ve --ad ya da --ad=değer",
      "%(alan)s ve %% ve -ad ya da --ad=değer",
      "%(alan)s ve %% ve --ad ya da --ad değer",
    ]) {
      expect(placeholders(broken)).not.toEqual(
        placeholders("%(field)s, %% and --name or --name=value"),
      );
    }
  });
});

describe("Turkish tone", () => {
  it("Turkish app strings speak with sen", () => {
    const offenders = Object.entries(translations.turkish)
      .filter(([key]) => !TONE_EXEMPT_KEY.test(key))
      .map(([key, text]) => [key, findSizForms(text)] as const)
      .filter(([, words]) => words.length > 0)
      .map(([key, words]) => `${key}: ${words.join(", ")}`);
    expect(offenders).toEqual([]);
  });

  it("placeholders unchanged", () => {
    const mismatched = Object.entries(translations.turkish)
      .filter(([key, text]) => {
        const english = translations.english[key];
        return (
          english !== undefined &&
          placeholders(text).join() !== placeholders(english).join()
        );
      })
      .map(([key]) => key);
    expect(mismatched).toEqual([]);
  });

  it("Turkish release notes speak with sen", () => {
    type Copy = {
      title: string;
      intro: string;
      highlights?: { title: string; text: string }[];
      fixes?: string[];
    };
    const notes = import.meta.glob<{ tr: Copy }>("../../releases/*.json", {
      eager: true,
      import: "default",
    });
    const offenders = Object.entries(notes).flatMap(([path, { tr }]) =>
      [
        tr.title,
        tr.intro,
        ...(tr.highlights ?? []).flatMap((h) => [h.title, h.text]),
        ...(tr.fixes ?? []),
      ]
        .map((text) => findSizForms(text))
        .filter((words) => words.length > 0)
        .map((words) => `${path}: ${words.join(", ")}`),
    );
    expect(offenders).toEqual([]);
  });
});
