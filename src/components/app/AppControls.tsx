import type { RefObject } from "react";
import { GreetingLine } from "../decor/GreetingLine";
import { AnimatePresence, motion } from "framer-motion";
import { LayoutGrid, Menu, Wifi, Terminal, Filter, ArrowUpDown, RefreshCw, Trash2 } from "lucide-react";
import type { NamingSettings } from "../../features/fileName/exampleName";
import type { ProfilePatch } from "../../lib/ipc/types";
import type { AppState } from "../../state/appState";
import { PathModal } from "./PathModal";
import { UrlInput, type UrlSmartProps } from "./UrlInput";
import { FollowDot } from "../follow/FollowPill";
import { ResolutionSelector } from "./ResolutionSelector";

interface AppControlsProps {
  viewMode: AppState["viewMode"];
  viewHover: AppState["viewHover"];
  heroEmpty: boolean;
  url: string;
  clipboardEnabled: boolean;
  filterMenuOpen: boolean;
  outputDir: string;
  pathInput: string;
  pathTouched: boolean;
  pathExists: boolean;
  naming: NamingSettings | null;
  namingProfileId: string | null;
  onNamingChange: (patch: ProfilePatch) => void;
  showPathTooltip: boolean;
  pathModalOpen: boolean;
  viewLabels: Record<string, string>;
  t: (key: string) => string;
  resolutionSelectorProps: React.ComponentProps<typeof ResolutionSelector>;
  urlSmartProps: UrlSmartProps;
  filterMenuRef: RefObject<HTMLDivElement>;
  pathButtonRef: RefObject<HTMLButtonElement>;
  pathRef: RefObject<HTMLDivElement>;
  onToggleClipboard: () => void;
  onUrlChange: (value: string) => void;
  onSubmit: () => Promise<void>;
  onRedo: () => Promise<void>;
  onClear: () => void;
  onSetViewMode: (mode: AppState["viewMode"]) => void;
  onSetViewHover: (mode: AppState["viewHover"]) => void;
  onToggleFilterMenu: () => void;
  onToggleOrder: () => void;
  onRestartErrors: () => Promise<void>;
  onClearFinished: () => void;
  onTogglePathTooltip: (open: boolean) => void;
  onTogglePathModal: () => void;
  onClosePathModal: () => void;
  onBrowsePath: () => Promise<void>;
  onPrimePath: () => void;
}

export function AppControls({
  viewMode,
  viewHover,
  heroEmpty,
  url,
  clipboardEnabled,
  filterMenuOpen,
  outputDir,
  pathInput,
  pathTouched,
  pathExists,
  naming,
  namingProfileId,
  onNamingChange,
  showPathTooltip,
  pathModalOpen,
  viewLabels,
  t,
  resolutionSelectorProps,
  urlSmartProps,
  filterMenuRef,
  pathButtonRef,
  pathRef,
  onToggleClipboard,
  onUrlChange,
  onSubmit,
  onRedo,
  onClear,
  onSetViewMode,
  onSetViewHover,
  onToggleFilterMenu,
  onToggleOrder,
  onRestartErrors,
  onClearFinished,
  onTogglePathTooltip,
  onTogglePathModal,
  onClosePathModal,
  onBrowsePath,
  onPrimePath
}: AppControlsProps) {
  const viewToggleButton = (mode: AppState["viewMode"], icon: JSX.Element) => (
    <div className="relative h-8 w-8">
      {viewMode === mode && (
        <motion.span
          layoutId="viewActiveBg"
          className="absolute inset-0 rounded-md bg-[var(--accent-fill)]"
          transition={{ duration: 0.16, ease: "easeOut" }}
        />
      )}
      <button
        onClick={() => onSetViewMode(mode)}
        onMouseEnter={() => onSetViewHover(mode)}
        onMouseLeave={() => onSetViewHover(null)}
        className={`relative z-10 h-8 w-8 rounded-md flex items-center justify-center ${viewMode === mode ? "text-white" : "text-gray-400"
          }`}
      >
        {icon}
      </button>
      {mode === "cloud" && <FollowDot />}
      <AnimatePresence>
        {viewHover === mode && (
          <motion.span
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            className="absolute bottom-full mb-1 -translate-x-1/2 text-[12px] leading-5 text-[var(--text-inverse)] bg-[var(--bg-light)] px-3 py-1 rounded-lg shadow-sm whitespace-nowrap text-center pointer-events-none"
          >
            {viewLabels[mode]}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <section
      className={`px-4 pt-4 ${viewMode === "grid" && !heroEmpty ? "pb-3" : "pb-0"
        } space-y-2 select-none sticky top-12 z-[49] bg-[var(--bg-deep)]`}
    >
      <UrlInput
        url={url}
        clipboardEnabled={clipboardEnabled}
        onToggleClipboard={onToggleClipboard}
        onUrlChange={onUrlChange}
        onSubmit={onSubmit}
        onRedo={onRedo}
        onClear={onClear}
        onOpenFollow={() => onSetViewMode("cloud")}
        resolutionSelectorProps={resolutionSelectorProps}
        {...urlSmartProps}
      />

      <div className="w-full px-4 pt-5">
        <div className="relative flex flex-wrap items-center justify-between gap-4 w-full">
          {/* A special day's greeting, centred in the row; it takes no clicks. */}
          <GreetingLine />

          {/* LEFT: view toggles */}
          <div className="flex items-center bg-transparent gap-0 flex-shrink-0">
            {viewToggleButton("grid", <LayoutGrid size={17} />)}
            <span className="h-5 w-px mt-0 bg-[var(--line)]" />
            {viewToggleButton("list", <Menu size={17} />)}
            <span className="h-5 w-px bg-[var(--line)]" />
            {viewToggleButton("cloud", <Wifi size={17} />)}
            <span className="h-5 w-px bg-[var(--line)]" />
            {viewToggleButton("terminal", <Terminal size={17} />)}
          </div>

          {/* RIGHT GROUP - filter icon first, then path button */}
          <div className="flex items-center gap-3 relative">

            {/* FILTER BUTTON */}
            <div className="relative" ref={filterMenuRef}>
              <button
                className="h-9 w-9 rounded-md border border-transparent bg-transparent text-[var(--accent)] flex items-center justify-center"
                onClick={onToggleFilterMenu}
                aria-label={t("filter.menu")}
              >
                <Filter size={16} strokeWidth={2.5} />
              </button>
              <AnimatePresence>
                {filterMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    className="absolute right-0 top-full mt-3 w-80 bg-[var(--bg-card)] border border-[var(--line)] rounded-lg shadow-[0_18px_32px_rgba(0,0,0,0.55)] overflow-hidden z-50"
                  >
                    <button
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm  text-gray-200 hover:bg-white/5 text-left whitespace-nowrap"
                      onClick={onToggleOrder}
                    >
                      <ArrowUpDown size={16} className="text-white" />
                      <span>{t("filter.short")}</span>
                    </button>
                    <div className="border-t border-[var(--line-strong)]" />
                    <button
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-gray-200 hover:bg-white/5 text-left whitespace-nowrap"
                      onClick={onRestartErrors}
                    >
                      <RefreshCw size={16} className="text-white" />
                      <span>{t("filter.restartDownloads")}</span>
                    </button>
                    <button
                      className="w-full flex items-center gap-3 px-4 py-3 text-sm text-gray-200 hover:bg-white/5 text-left whitespace-nowrap"
                      onClick={onClearFinished}
                    >
                      <Trash2 size={16} className="text-white" />
                      <span>{t("filter.clearDownloads")}</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* PATH BUTTON */}
            <PathModal
              outputDir={outputDir}
              pathInput={pathInput}
              pathTouched={pathTouched}
              pathExists={pathExists}
              naming={naming}
              namingProfileId={namingProfileId}
              onNamingChange={onNamingChange}
              showPathTooltip={showPathTooltip}
              pathModalOpen={pathModalOpen}
              onToggleTooltip={onTogglePathTooltip}
              onToggleModal={onTogglePathModal}
              onCloseModal={onClosePathModal}
              onBrowse={onBrowsePath}
              onPrimePath={onPrimePath}
              pathButtonRef={pathButtonRef}
              pathRef={pathRef}
            />
          </div>
        </div>
      </div>

      <div className="w-screen border-b border-[var(--line)] mt-0 relative left-1/2 -translate-x-1/2" />
    </section>
  );
}

