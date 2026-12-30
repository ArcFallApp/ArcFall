import { RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { FolderCog, Lock, Search } from "lucide-react";
import { Tooltip } from "../Tooltip";
import { useI18n } from "../../hooks/useI18n";
import { FileNameEditor } from "../fileName/FileNameEditor";
import type { NamingSettings } from "../../features/fileName/exampleName";
import type { ProfilePatch } from "../../lib/ipc/types";
import { selectApp, useSettingsStore } from "../../features/settings/useSettingsStore";

interface Props {
  outputDir: string;
  pathInput: string;
  pathTouched: boolean;
  pathExists: boolean;
  /** The shown profile's file-name settings; null before the settings are read. */
  naming: NamingSettings | null;
  /** The profile `naming` belongs to (the `</>` view reads its template). */
  namingProfileId: string | null;
  /** Stores a file-name change in the shown profile (the same patch the settings window sends). */
  onNamingChange: (patch: ProfilePatch) => void;
  showPathTooltip: boolean;
  pathModalOpen: boolean;
  onToggleTooltip: (open: boolean) => void;
  onToggleModal: () => void;
  onCloseModal: () => void;
  onBrowse: () => void;
  onPrimePath: () => void;
  pathButtonRef: RefObject<HTMLButtonElement>;
  pathRef: RefObject<HTMLDivElement>;
}

export function PathModal({
  outputDir,
  pathInput,
  pathTouched,
  pathExists,
  naming,
  namingProfileId,
  onNamingChange,
  showPathTooltip,
  pathModalOpen,
  onToggleTooltip,
  onToggleModal,
  onCloseModal,
  onBrowse,
  onPrimePath,
  pathButtonRef,
  pathRef
}: Props) {
  const { t, tRich } = useI18n();
  // The level is an app setting: the folder window follows it like the settings window.
  const expert = useSettingsStore(s => selectApp(s)?.settingsLevel === "expert");
  const pathError = pathTouched && (!pathInput.trim() || !pathExists);
  return (
    <div className="flex items-center gap-3 relative flex-wrap justify-end" ref={pathRef}>
      <div className="relative">
        <Tooltip anchorRef={pathButtonRef} open={showPathTooltip && !!(outputDir || pathInput)} offset={30} animate={false} showArrow showShadow>
          <span className="block overflow-hidden text-ellipsis whitespace-nowrap max-w-[520px]">{outputDir || pathInput || ""}</span>
        </Tooltip>
        <button
          ref={pathButtonRef}
          onMouseEnter={() => {
            onToggleTooltip(true);
          }}
          onMouseLeave={() => onToggleTooltip(false)}
          onClick={() => {
            onPrimePath();
            onToggleModal();
          }}
          className="h-8 rounded-full border border-[var(--accent)] text-[11px] font-semibold px-3 pr-4 bg-transparent hover:bg-[rgb(var(--accent-rgb)/0.08)] flex items-center gap-2 no-drag text-[var(--accent)]"
        >
          <span className="text-[var(--accent)]">
            <FolderCog size={16} />
          </span>
          <span className="text-[var(--accent)] whitespace-nowrap">{shortenPath(outputDir ?? "")}</span>
        </button>
      </div>
      <AnimatePresence>
        {pathModalOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="absolute right-0 top-full mt-2 w-[640px] bg-[var(--bg-field)] border border-[var(--line)] rounded-xl shadow-[0_18px_36px_rgba(0,0,0,0.55)] p-5 space-y-4 z-30 text-left"
          >
            <div className="flex items-start justify-between">
              <div>
                <div className="text-[16px] font-semibold text-white">{t("folderpath.title")}</div>
                <p className="text-[12px] text-gray-300 mt-1 leading-relaxed">
                  {tRich("folderpath.description")}
                </p>
              </div>
              <button className="text-gray-400 hover:text-white" onClick={onCloseModal}>
                ✕
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-semibold text-gray-100"> {t("folderpath.outputDirectory")} </div>
              <div className={`h-12 rounded-md border border-[var(--line)] bg-[var(--bg-field)] flex items-center px-3 gap-2 ${pathError ? "ring-1 ring-[var(--err-strong)]" : ""}`}>
                <Lock size={16} className={`${pathError ? "text-[var(--err-strong)]" : "text-gray-400"}`} />
                <input
                  className="flex-1 bg-transparent outline-none text-[var(--text-menu)] placeholder:text-gray-500 cursor-not-allowed"
                  value={pathInput}
                  placeholder="D:\\Archive\\Film\\Türk Filmleri\\Hababam Sınıfı\\"
                  readOnly
                />
                <button
                  className="h-10 w-10 rounded-md text-gray-300 hover:text-white bg-transparent flex items-center justify-center"
                  onClick={onBrowse}
                  aria-label={t("common.browse")}
                >
                  <Search size={16} />
                </button>
              </div>
              {pathError && <div className="text-xs text-[var(--err-strong)]">{t("folderpath.errorFolder")}</div>}
            </div>

            {naming && namingProfileId && (
              <FileNameEditor settings={naming} profileId={namingProfileId} onChange={onNamingChange} title={t("folderpath.fileTemplate")} expert={expert} />
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const shortenPath = (path: string, maxLen = 25) => {
  if (!path) return "";

  const normalized = path.replace(/\//g, "\\");

  if (normalized.length <= maxLen) return normalized;

  const front = normalized.slice(0, 5);
  const back = normalized.slice(-10);

  return `${front}...\\...${back}`;
};
