import { useWhatsNewStore } from "../../../features/whatsNew/useWhatsNewStore";
import licenseText from "../../../../LICENSE?raw";
import { PROJECT_LINKS } from "../../../config/projectLinks";

type T = (key: string) => string;
type Rich = (key: string, options?: { values?: Record<string, string | number> }) => string;

const buttonClass = "h-9 px-3.5 rounded-md border border-[var(--line-strong)] text-[13px] font-semibold text-white hover:bg-white/5";

/** "ArcFall <version>" and the What's new window, which opens above the settings window. */
export function VersionInfo({ t, rich }: { t: T; rich: Rich }) {
  const version = useWhatsNewStore(s => s.appVersion);
  return (
    <div className="flex items-center gap-3">
      {version && <span className="text-[13.5px] font-semibold text-white">{rich("settings.about.version", { values: { version } })}</span>}
      <button type="button" onClick={() => useWhatsNewStore.getState().openAll()} className={buttonClass}>
        {t("settings.about.whatsNew")}
      </button>
    </div>
  );
}

/** The project page on GitHub: source, releases and feedback. */
export function ProjectLink({ t }: { t: T }) {
  return (
    <a href={PROJECT_LINKS.repo} target="_blank" rel="noreferrer" className={`${buttonClass} inline-flex items-center`}>
      {t("settings.about.openProject")}
    </a>
  );
}

export function LicenseButton({ t, open, onToggle }: { t: T; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={buttonClass}>
      {t(open ? "settings.about.hideLicense" : "settings.about.showLicense")}
    </button>
  );
}

/** The bundled LICENSE file; no link leaves the app. */
export function LicenseText() {
  return (
    <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--bg-field)] border border-[var(--line-strong)] p-3 text-[11.5px] leading-relaxed text-gray-300">
      {licenseText}
    </pre>
  );
}
