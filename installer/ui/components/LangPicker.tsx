import type { Lang } from "../i18n";

const LANGS: Lang[] = ["tr", "en"];

export function LangPicker({ lang, onChange, label }: { lang: Lang; onChange: (l: Lang) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex items-center rounded-md border border-white/10 text-[11px]">
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => onChange(l)}
          aria-pressed={l === lang}
          className={`px-2 py-0.5 uppercase tracking-wide transition-colors ${
            l === lang ? "bg-white/10 text-white" : "text-gray-500 hover:text-gray-300"
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
