import { useRef, useState } from "react";
import { useEscapeToClose } from "../../../hooks/useSettingsLayer";
import { Plus } from "lucide-react";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import { useDownloads } from "../../../store/useDownloads";

type T = (key: string) => string;
type Rich = (key: string, options?: { values?: Record<string, string | number> }) => string;

const buttonClass =
  "h-9 px-3.5 rounded-md border border-[var(--line-strong)] text-[13px] font-semibold text-white hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed";
const smallButton = "h-8 px-2.5 rounded-md text-[12.5px] font-semibold";

/** "Export…" opens a list of ticked profiles; the file dialog comes from Rust after "Export". */
export function ExportProfiles({ t }: { t: T }) {
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const [open, setOpen] = useState(false);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEscapeToClose(open, () => {
    setOpen(false);
    toggleRef.current?.focus();
  });
  const ids = profiles.filter(p => !unticked.has(p.id)).map(p => p.id);

  const run = async () => {
    if (ids.length === 0) return;
    // false = cancelled in the dialog (nothing to say) or failed (the store already said why).
    if (await useSettingsStore.getState().exportProfiles(ids)) {
      useDownloads.getState().pushNotification({ message: t("settings.profiles.exported"), type: "success" });
      setOpen(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <button ref={toggleRef} type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className={buttonClass}>
        {t("settings.profiles.exportButton")}
      </button>
      {open && (
        <div className="w-[260px] rounded-lg border border-[var(--line-strong)] bg-[var(--bg-raised)] p-3">
          <div className="text-[12px] text-[var(--text-icon)] mb-2">{t("settings.profiles.exportPick")}</div>
          <div className="max-h-48 overflow-y-auto space-y-1">
            {profiles.map(p => (
              <label key={p.id} className="flex items-center gap-2 text-[13px] text-gray-200 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label={p.name}
                  checked={!unticked.has(p.id)}
                  onChange={() =>
                    setUnticked(prev => {
                      const next = new Set(prev);
                      if (next.has(p.id)) next.delete(p.id);
                      else next.add(p.id);
                      return next;
                    })
                  }
                  className="accent-[var(--accent)]"
                />
                <span className="truncate">{p.name}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              disabled={ids.length === 0}
              onClick={() => void run()}
              className="h-8 px-3 rounded-md bg-[var(--accent-fill)] text-white text-[12.5px] font-semibold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {t("settings.profiles.exportConfirm")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ImportProfiles({ t }: { t: T }) {
  return (
    <button type="button" onClick={() => void useSettingsStore.getState().pickImport()} className={buttonClass}>
      {t("settings.profiles.importButton")}
    </button>
  );
}

/** Every profile with its rename and delete buttons; Default has neither. */
export function ManageProfiles({ t, rich }: { t: T; rich: Rich }) {
  const view = useSettingsStore(s => s.view);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!view) return null;

  const startRename = (id: string, name: string) => {
    setConfirming(null);
    setRenaming(id);
    setDraft(name);
  };
  const commitRename = async (id: string, current: string) => {
    if (draft.trim() === current) {
      setRenaming(null);
      return;
    }
    // On a refusal the field stays open with the typed name; the store shows Rust's reason.
    if (await useSettingsStore.getState().renameProfile(id, draft)) setRenaming(null);
  };
  const createProfile = async () => {
    // No source given: Rust copies the active profile and makes the name unique.
    const created = await useSettingsStore.getState().createProfile(t("settings.profiles.newName"));
    if (created) startRename(created.id, created.name);
  };

  return (
    <div className="space-y-1.5">
      {view.profiles.map(p => {
        const isDefault = p.id === "default";
        return (
          <div
            key={p.id}
            data-testid={`profile-row-${p.id}`}
            className="flex items-center gap-3 min-h-[44px] px-3 rounded-lg bg-[var(--bg-raised)] border border-[var(--line-strong)]"
          >
            {renaming === p.id ? (
              <input
                autoFocus
                type="text"
                aria-label={t("settings.profiles.nameLabel")}
                value={draft}
                maxLength={40}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") void commitRename(p.id, p.name);
                  if (e.key === "Escape") {
                    // Escape here cancels the rename only, not the whole window.
                    e.stopPropagation();
                    e.nativeEvent.stopImmediatePropagation();
                    setRenaming(null);
                  }
                }}
                className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--accent)] text-[13px] text-white focus:outline-none"
              />
            ) : (
              <span className="flex-1 min-w-0 truncate text-[13.5px] font-semibold text-white">{p.name}</span>
            )}
            {p.id === view.activeProfileId && (
              <span className="shrink-0 px-1.5 h-[18px] inline-flex items-center rounded text-[10.5px] font-bold text-white bg-[var(--accent-fill)]">
                {t("settings.profiles.active")}
              </span>
            )}
            {!isDefault && confirming === p.id && (
              <>
                <span className="text-[12.5px] text-[var(--warn-soft)]">{rich("settings.profiles.deleteConfirm", { values: { name: p.name } })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirming(null);
                    void useSettingsStore.getState().deleteProfile(p.id);
                  }}
                  className={`${smallButton} bg-[var(--err-fill)] text-white hover:brightness-110`}
                >
                  {t("settings.profiles.deleteYes")}
                </button>
                <button type="button" onClick={() => setConfirming(null)} className={`${smallButton} text-gray-300 hover:text-white`}>
                  {t("settings.profiles.cancel")}
                </button>
              </>
            )}
            {!isDefault && confirming !== p.id && renaming !== p.id && (
              <>
                <button type="button" onClick={() => startRename(p.id, p.name)} className={`${smallButton} text-gray-300 hover:text-white hover:bg-white/5`}>
                  {t("settings.profiles.rename")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRenaming(null);
                    setConfirming(p.id);
                  }}
                  className={`${smallButton} text-[var(--err-text)] hover:bg-[rgb(var(--err-text-rgb)/0.1)]`}
                >
                  {t("settings.profiles.delete")}
                </button>
              </>
            )}
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => void createProfile()}
        className="mt-1 h-9 px-3 rounded-md text-[13px] font-semibold text-[var(--accent-text)] hover:bg-white/5 flex items-center gap-1.5"
      >
        <Plus size={15} />
        {t("settings.profiles.new")}
      </button>
    </div>
  );
}
