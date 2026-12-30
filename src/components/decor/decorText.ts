import type { DecorText } from "../../features/decor/dayDecor";

type T = (key: string) => string;

/** One calendar text in the screen's language: fills {date} ("29 Ekim 1923"), {n} and {y}. */
export function formatDecorText(t: T, text: DecorText): string {
  const v = text.values ?? {};
  const date = v.date ? `${v.date[0]} ${t(`decor.month.${v.date[1]}`)} ${v.date[2]}` : null;
  return t(text.key).replace(/\{(date|n|y)\}/g, (whole, k: "date" | "n" | "y") => {
    const value = k === "date" ? date : v[k];
    return value != null ? String(value) : whole;
  });
}
