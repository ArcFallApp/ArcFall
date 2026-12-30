// Screen 4: ready (Launch / Close) or, when the app's own step failed, the error variant.
import { useState } from "react";
import { shortVersion } from "@app/features/dependencies/dependencyModel";
import { api, COMPONENT_LABEL, type FinishedEvent } from "../api";
import { GhostButton, PrimaryButton } from "../components/Controls";
import { t, type Lang } from "../i18n";

export function Done({ lang, result }: { lang: Lang; result: FinishedEvent }) {
  const [launchError, setLaunchError] = useState<string | null>(null);

  if (!result.ok) {
    return (
      <div className="absolute inset-x-[30px] bottom-6">
        <div className="text-[22px] font-bold text-white">
          <span className="text-[var(--err)]">!</span> {t(lang, "done.failedTitle")}
        </div>
        <div className="mt-1 text-[12.5px] text-gray-400">{t(lang, "done.failedBody")}</div>
        {result.error && <div className="mt-1 truncate text-[11.5px] text-gray-500">{result.error}</div>}
        <div className="mt-4 flex justify-end gap-2.5">
          <GhostButton onClick={() => void api.openLog()}>{t(lang, "done.openLog")}</GhostButton>
          <PrimaryButton onClick={() => void api.closeWindow()}>{t(lang, "done.close")}</PrimaryButton>
        </div>
      </div>
    );
  }

  const installed = result.components.filter((c) => c.ok);
  const anyFailed = result.components.some((c) => !c.ok);
  const launch = () => api.launchApp().catch((e) => setLaunchError(String(e)));
  return (
    <div className="absolute inset-x-[30px] bottom-6">
      <div className="flex items-end justify-between">
        <div className="text-[24px] font-bold text-white">
          <span className="text-[var(--accent)]">✓</span> {t(lang, "done.title")}
        </div>
        <div className="flex gap-2.5">
          <GhostButton onClick={() => void api.closeWindow()}>{t(lang, "done.close")}</GhostButton>
          <PrimaryButton big onClick={() => void launch()}>
            {t(lang, "done.launch")}
          </PrimaryButton>
        </div>
      </div>
      {installed.length > 0 && (
        <div className="mt-3 text-[11.5px] text-gray-400">
          {installed.map((c, i) => (
            <span key={c.tool}>
              {i > 0 && " · "}
              <span>{c.version ? `${COMPONENT_LABEL[c.tool]} ${shortVersion(c.version)}` : COMPONENT_LABEL[c.tool]}</span>
            </span>
          ))}
        </div>
      )}
      {anyFailed && (
        <p role="status" className="mt-2.5 rounded-lg border border-[rgb(var(--warn-rgb)/0.3)] bg-[rgb(var(--warn-rgb)/0.1)] px-3 py-2 text-[12px] text-[var(--warn-soft)]">
          {t(lang, "done.componentsFailed")}
        </p>
      )}
      {launchError && <div className="mt-2 text-[11.5px] text-[var(--err-text)]">{launchError}</div>}
    </div>
  );
}
