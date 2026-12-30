import { t, type Lang } from "../i18n";

/** Shown above the action button while ArcFall is open; pressing the button is the consent. */
export function RunningAppNotice({ lang, activeDownloads }: { lang: Lang; activeDownloads: number }) {
  const text =
    activeDownloads === 0
      ? t(lang, "running.idle")
      : t(lang, activeDownloads === 1 ? "running.withOneDownload" : "running.withDownloads", { n: activeDownloads });
  return (
    <p role="status" className="rounded-lg border border-[rgb(var(--warn-rgb)/0.3)] bg-[rgb(var(--warn-rgb)/0.1)] px-3 py-2 text-[12px] text-[var(--warn-soft)]">
      {text}
    </p>
  );
}
