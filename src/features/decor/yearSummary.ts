/**
 * The year's summary under Türük's New Year bubble: "2026’da ArcFall ile 342 dosya indirdin · 58 GB".
 * Pure: the count comes from the local year-stats file (useYearSummary).
 */
import type { Language } from "../../i18n/translations";

type T = (key: string) => string;

const ONES = ["", "de", "de", "te", "te", "te", "da", "de", "de", "da"];
const TENS = ["", "da", "de", "da", "ta", "de", "ta", "te", "de", "da"];

/** The Turkish case ending after a year, by the last word read aloud ("2026’da", "2040’ta"). */
export function trYearSuffix(y: number): string {
  const ek = y % 10 ? ONES[y % 10] : y % 100 ? TENS[(y % 100) / 10] : "de"; // "yüz", "bin" → de
  return `’${ek}`;
}

const locale = (lang: Language) => (lang === "turkish" ? "tr-TR" : "en-US");

/** 1000-based: whole MB under a gigabyte (at least 1), one decimal under ten GB, whole GB above. */
export function formatYearBytes(bytes: number, lang: Language): string {
  if (bytes < 1e9) {
    const mb = Math.max(1, Math.round(bytes / 1e6));
    return `${new Intl.NumberFormat(locale(lang)).format(mb)} MB`;
  }
  const gb = bytes / 1e9;
  const digits = gb < 10 ? 1 : 0;
  return `${new Intl.NumberFormat(locale(lang), { maximumFractionDigits: digits }).format(gb)} GB`;
}

export function formatYearSummary(
  t: T,
  lang: Language,
  year: number,
  total: { files: number; bytes: number }
): string | null {
  if (!(total.files >= 1)) return null;
  const n = new Intl.NumberFormat(locale(lang)).format(total.files);
  const key = total.files === 1 ? "decor.newYear.summaryOne" : "decor.newYear.summary";
  const values: Record<string, string> = { y: String(year), ek: trYearSuffix(year), n };
  const line = t(key).replace(/\{(y|ek|n)\}/g, (_, k: string) => values[k]);
  return total.bytes > 0 ? `${line} · ${formatYearBytes(total.bytes, lang)}` : line;
}
