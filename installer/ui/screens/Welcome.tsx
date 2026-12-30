// Screen 1: the hero, one action button (plus a quiet "Uninstall" over an existing install), the components box and the Options link.
import type { Context } from "../api";
import { missingMb, type Choices } from "../choices";
import { Check, GhostButton, LinkButton, PrimaryButton } from "../components/Controls";
import { RunningAppNotice } from "../components/RunningAppNotice";
import { t, type Key, type Lang } from "../i18n";

export const ACTION_KEY: Record<Context["action"], Key> = {
  fresh: "welcome.install",
  upgrade: "welcome.upgrade",
  repair: "welcome.repair",
  downgrade: "welcome.downgrade",
};

export function Welcome({
  lang,
  ctx,
  choices,
  onChoices,
  onOptions,
  onStart,
  onUninstall,
}: {
  lang: Lang;
  ctx: Context;
  choices: Choices;
  onChoices: (c: Choices) => void;
  onOptions: () => void;
  onStart: () => void;
  onUninstall: () => void;
}) {
  const missing = ctx.missing_components;
  const anySelected = choices.components.length > 0;
  return (
    <div className="absolute inset-x-[30px] bottom-[22px]">
      {(ctx.running || ctx.action === "downgrade") && (
        <div className="mb-3 space-y-2">
          {ctx.action === "downgrade" && (
            <p role="alert" className="rounded-lg border border-[rgb(var(--err-rgb)/0.3)] bg-[rgb(var(--err-rgb)/0.1)] px-3 py-2 text-[12px] text-[var(--err-soft)]">
              {t(lang, "welcome.downgradeWarning", { v: ctx.installed_version ?? "?" })}
            </p>
          )}
          {ctx.running && <RunningAppNotice lang={lang} activeDownloads={ctx.running.active_downloads} />}
        </div>
      )}
      <div className="flex items-end justify-between">
        <div>
          <div className="text-[28px] font-bold leading-tight text-white">ArcFall</div>
          <div className="text-[12.5px] text-gray-400">{t(lang, "common.version", { v: ctx.version })}</div>
        </div>
        <div className="flex items-center gap-2.5">
          {ctx.action !== "fresh" && (
            <GhostButton onClick={onUninstall}>{t(lang, "welcome.uninstall")}</GhostButton>
          )}
          <PrimaryButton big onClick={onStart}>
            {t(lang, ACTION_KEY[ctx.action])}
          </PrimaryButton>
        </div>
      </div>
      <div className="mt-3 flex min-h-[28px] items-center justify-between">
        {missing.length > 0 ? (
          <Check
            checked={anySelected}
            onChange={(on) => onChoices({ ...choices, components: on ? [...missing] : [] })}
          >
            {t(lang, "welcome.components", { mb: missingMb(ctx) })}
          </Check>
        ) : (
          <span />
        )}
        <LinkButton onClick={onOptions}>{t(lang, "welcome.options")}</LinkButton>
      </div>
    </div>
  );
}
