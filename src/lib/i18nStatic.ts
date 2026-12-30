// lib/i18nStatic.ts
import { translations } from "../i18n/translations";
import { useMenuStore } from "../store/useMenu";

export function tStatic(key: string, fallback?: string) {
  const lang = useMenuStore.getState().language;
  const dict = translations[lang] || translations.english;
  return dict[key] ?? fallback ?? key;
}
