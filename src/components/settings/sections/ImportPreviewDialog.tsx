import { useState } from "react";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import type { DangerPick, ImportPreview } from "../../../lib/ipc/types";
import { useDownloads } from "../../../store/useDownloads";

type T = (key: string) => string;
type Rich = (key: string, options?: { values?: Record<string, string | number> }) => string;

/**
 * What an import will add, before anything is stored: each profile's name and the name it gets,
 * and how many of its values Rust dropped. "Import" sends the preview's token; Rust keeps the
 * checked profiles, so nothing from the file is read again.
 *
 * Dangerous values in the file (Ayarlar 3b-2) are listed whole, each with a box that starts
 * unticked; only the ticked ones are named to Rust (place + field, never a value), and Rust asks
 * about them once in its own window.
 */
export function ImportPreviewDialog({ t, rich }: { t: T; rich: Rich }) {
  const preview = useSettingsStore(s => s.importPreview);
  if (!preview) return null;
  // A new preview starts with nothing ticked.
  return <Preview key={preview.token} preview={preview} t={t} rich={rich} />;
}

const same = (a: DangerPick, b: DangerPick) => a.profile === b.profile && a.field === b.field;

function Preview({ preview, t, rich }: { preview: ImportPreview; t: T; rich: Rich }) {
  const [picks, setPicks] = useState<DangerPick[]>([]);
  const { cancelImport } = useSettingsStore.getState();
  const hasDanger = preview.profiles.some(p => p.danger.length > 0);

  const toggle = (pick: DangerPick) =>
    setPicks(current => (current.some(p => same(p, pick)) ? current.filter(p => !same(p, pick)) : [...current, pick]));

  const run = async () => {
    // A refusal is shown by the store; the preview stays open (ticks as they were) so the user can
    // change them or cancel. Cancel in Rust's window also keeps it open, without a message.
    if (await useSettingsStore.getState().confirmImport(picks)) {
      useDownloads.getState().pushNotification({ message: t("settings.profiles.imported"), type: "success" });
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-preview-title"
        className="w-full max-w-[460px] max-h-[80vh] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)]"
      >
        <div className="px-5 pt-5">
          <h3 id="import-preview-title" className="text-[17px] font-bold text-white">
            {t("settings.profiles.previewTitle")}
          </h3>
          <p className="mt-1 text-[13px] text-[var(--text-icon)]">{t("settings.profiles.previewDesc")}</p>
          {preview.skipped > 0 && (
            <p className="mt-2 text-[12.5px] text-[var(--warn-soft)]">{rich("settings.profiles.skipped", { values: { n: preview.skipped } })}</p>
          )}
          {/* Smart Mode rules that come with the profiles (counts from the same run as the import). */}
          {preview.rules > 0 && (
            <p className="mt-2 text-[12.5px] text-[var(--text-menu)]">{rich("settings.profiles.rules", { values: { n: preview.rules } })}</p>
          )}
          {preview.rulesWithoutProfile > 0 && (
            <p className="mt-1 text-[12.5px] text-[var(--warn-soft)]">
              {rich("settings.profiles.rulesWithoutProfile", { values: { n: preview.rulesWithoutProfile } })}
            </p>
          )}
          {preview.rulesSkipped > 0 && (
            <p className="mt-1 text-[12.5px] text-[var(--warn-soft)]">{rich("settings.profiles.rulesSkipped", { values: { n: preview.rulesSkipped } })}</p>
          )}
          {hasDanger && <p className="mt-2 text-[12.5px] font-semibold text-[var(--warn)]">{t("settings.profiles.dangerNote")}</p>}
        </div>
        <ul className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {preview.profiles.map((p, i) => (
            <li key={i} className="rounded-lg bg-[var(--bg-raised)] border border-[var(--line-strong)] px-3 py-2">
              <div className="text-[13.5px] font-semibold text-white break-words">{`${p.name} → ${p.finalName}`}</div>
              {p.droppedFields > 0 && (
                <div className="mt-0.5 text-[12px] text-[var(--warn-soft)]">
                  {rich("settings.profiles.dropped", { values: { n: p.droppedFields } })}
                </div>
              )}
              {p.danger.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {p.danger.map(d => {
                    const pick = { profile: i, field: d.field };
                    const title = t(`settings.row.${d.field}.title`);
                    const shown = typeof d.value === "boolean" ? t(d.value ? "settings.profiles.dangerOn" : "settings.profiles.dangerOff") : d.value;
                    return (
                      <li
                        key={d.field}
                        className="rounded-md border border-[rgb(var(--warn-rgb)/0.4)] bg-[rgb(var(--warn-rgb)/0.1)] px-2.5 py-1.5"
                        style={{ boxShadow: "inset 3px 0 0 var(--warn)" }}
                      >
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            className="mt-0.5 accent-[var(--warn)]"
                            checked={picks.some(x => same(x, pick))}
                            onChange={() => toggle(pick)}
                          />
                          <span className="min-w-0">
                            <span className="block text-[12.5px] font-semibold text-[var(--warn)]">{title}</span>
                            <span className="block font-mono text-[12px] text-white break-all whitespace-pre-wrap">{shown}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2 px-5 py-4 border-t border-[var(--line-strong)]">
          <button
            type="button"
            onClick={cancelImport}
            className="h-9 px-4 rounded-md border border-[var(--line-strong)] text-[13px] text-gray-200 hover:bg-white/5"
          >
            {t("settings.profiles.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void run()}
            className="h-9 px-4 rounded-md bg-[var(--accent-fill)] text-white text-[13px] font-semibold hover:brightness-110"
          >
            {t("settings.profiles.importConfirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
