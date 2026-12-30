// Screen 2: install folder, shortcuts, autostart, components, licence note.
import { api, COMPONENT_LABEL, COMPONENT_ORDER, type Context } from "../api";
import { withComponent, type Choices } from "../choices";
import { Check, GhostButton, LinkButton, PrimaryButton } from "../components/Controls";
import { t, type Lang } from "../i18n";
import { ACTION_KEY } from "./Welcome";

export function OptionsTitle({ lang, onBack }: { lang: Lang; onBack: () => void }) {
  return (
    <>
      <button
        type="button"
        aria-label={t(lang, "options.back")}
        onClick={onBack}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[15px] text-gray-300 hover:bg-white/5"
      >
        ←
      </button>
      <span data-tauri-drag-region className="text-[13px] font-semibold text-white">
        {t(lang, "options.title")}
      </span>
    </>
  );
}

export function Options({
  lang,
  ctx,
  choices,
  onChoices,
  onBack,
  onStart,
}: {
  lang: Lang;
  ctx: Context;
  choices: Choices;
  onChoices: (c: Choices) => void;
  onBack: () => void;
  onStart: () => void;
}) {
  const browse = async () => {
    const picked = await api.pickDir(choices.dir).catch(() => null);
    if (picked) onChoices({ ...choices, dir: picked });
  };
  return (
    <div className="flex h-full flex-col px-[34px] pb-[22px] pt-1.5">
      <div className="mb-1.5 text-[12.5px] text-gray-400">{t(lang, "options.dir")}</div>
      <div className="flex items-center gap-3 rounded-[9px] border border-[var(--line)] bg-[var(--bg-field)] px-3 py-2 text-[12.5px]">
        <span className={`flex-1 truncate ${ctx.dir_locked ? "text-gray-500" : "text-gray-300"}`} title={choices.dir}>
          {choices.dir}
        </span>
        <LinkButton disabled={ctx.dir_locked} onClick={() => void browse()} className="font-semibold">
          {t(lang, "options.browse")}
        </LinkButton>
      </div>
      {ctx.dir_locked && <div className="mt-1 text-[11.5px] text-gray-500">{t(lang, "options.dirLocked")}</div>}

      <div className="mt-3">
        <Check checked={choices.desktop} onChange={(v) => onChoices({ ...choices, desktop: v })}>
          {t(lang, "options.desktop")}
        </Check>
        <Check checked={choices.startMenu} onChange={(v) => onChoices({ ...choices, startMenu: v })}>
          {t(lang, "options.startMenu")}
        </Check>
        <Check checked={choices.autostart} onChange={(v) => onChoices({ ...choices, autostart: v })}>
          {t(lang, "options.autostart")}
        </Check>
      </div>

      <fieldset className="mt-3 rounded-[9px] border border-[var(--line)] px-3 pb-1.5 pt-0.5">
        <legend className="px-1 text-[12px] text-gray-400">{t(lang, "options.componentsTitle")}</legend>
        {COMPONENT_ORDER.map((key) => {
          const present = !ctx.missing_components.includes(key);
          return (
            <Check
              key={key}
              disabled={present}
              checked={present || choices.components.includes(key)}
              onChange={(on) => onChoices({ ...choices, components: withComponent(choices.components, key, on) })}
              hint={present ? t(lang, "options.present") : `~${ctx.component_mb[key] ?? 0} MB`}
            >
              {COMPONENT_LABEL[key]}
            </Check>
          );
        })}
      </fieldset>

      <div className="mt-auto flex items-center justify-between pt-3">
        <div className="flex flex-col gap-0.5 text-[11.5px] text-gray-500">
          <span>{t(lang, "options.gpl")}</span>
          {ctx.releases_url && (
            <a href={ctx.releases_url} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
              {t(lang, "options.allVersions")}
            </a>
          )}
        </div>
        <div className="flex gap-2.5">
          <GhostButton onClick={onBack}>{t(lang, "options.back")}</GhostButton>
          <PrimaryButton onClick={onStart}>{t(lang, ACTION_KEY[ctx.action])}</PrimaryButton>
        </div>
      </div>
    </div>
  );
}
