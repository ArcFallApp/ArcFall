import { AnimatePresence, motion } from "framer-motion";
import { RefObject } from "react";
import { ChevronRight, Filter, Plus, MoreHorizontal, Settings } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";

export type ProfileOption = { id: string; name: string };

interface Props {
  /** Name of the active profile. */
  profile: string;
  filteredProfiles: ProfileOption[];
  profileOpen: boolean;
  hoverProfile: string | null;
  menuProfile: string | null;
  filterText: string;
  profileRef: RefObject<HTMLDivElement>;
  onToggleOpen: () => void;
  onHoverProfile: (profile: string | null) => void;
  onMenuProfile: (profile: string | null) => void;
  /** Hover and row-menu state and every callback below take the profile id. */
  onSelectProfile: (id: string) => void;
  onFilterChange: (value: string) => void;
  onShowCreateConfig: (prefillName?: string) => void;
  onShowCopyModal: (id: string) => void;
  onOpenSettings: (id: string) => void;
}

export function ProfileSelector({
  profile,
  filteredProfiles,
  profileOpen,
  hoverProfile,
  menuProfile,
  filterText,
  profileRef,
  onToggleOpen,
  onHoverProfile,
  onMenuProfile,
  onSelectProfile,
  onFilterChange,
  onShowCreateConfig,
  onShowCopyModal,
  onOpenSettings
}: Props) {
  const {t} = useI18n();
  return (
    <div className="relative" ref={profileRef}>
      <button
        onClick={onToggleOpen}
        className={`flex items-center gap-2 rounded-lg px-2 py-1.5 border border-transparent transition ${
          profileOpen ? "bg-[var(--bg-root)] text-white" : "bg-[var(--bg-root)] text-gray-500 hover:text-white"
        }`}
      >
        <ChevronRight size={16} className={`transition-transform ${profileOpen ? "-rotate-90 text-[var(--accent)]" : "text-gray-500"}`} />
        <span className="text-[13px] font-semibold">{profile}</span>
      </button>
      <AnimatePresence>
        {profileOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            className="absolute right-0 bottom-full mb-2 w-80 bg-[var(--bg-card)] border border-[var(--line)] rounded-lg shadow-[0_18px_32px_rgba(0,0,0,0.45)] overflow-hidden"
          >
            {filteredProfiles.length === 0 ? (
              <div className="py-6 px-4 text-center text-gray-200">
                <div className="text-3xl mb-2">☹</div>
                <div className="text-sm font-semibold mb-1"> {t("profile.empty.title")} </div>
                <div className="text-sm text-[var(--accent)] mb-3">'{filterText || ""}'</div>
                <div className="text-xs text-gray-300 mb-3">
                  {t("profile.empty.protip")} <span className="px-1 rounded bg-[var(--bg-raised)] border border-[var(--line)]">Ctrl</span>
                  <span className="px-1 rounded bg-[var(--bg-raised)] border border-[var(--line)]">+</span>
                  <span className="px-1 rounded bg-[var(--bg-raised)] border border-[var(--line)]">Shift</span>
                  <span className="px-1 rounded bg-[var(--bg-raised)] border border-[var(--line)]">+</span>
                  <span className="px-1 rounded bg-[var(--bg-raised)] border border-[var(--line)]">F</span>
                </div>
                <button
                  className="text-[var(--accent)] text-sm font-semibold flex items-center gap-1 justify-center"
                  onClick={() => {
                    onToggleOpen();
                    onShowCreateConfig(filterText || "my-new-config-name");
                  }}
                >
                  <Plus size={14} />
                  {t("profile.create")}
                </button>
              </div>
            ) : (
              filteredProfiles.map((option, idx) => {
                const isDefault = option.id === "default";
                const isHovered = hoverProfile === option.id;
                const hasDivider = idx < filteredProfiles.length - 1;
                return (
                  <div
                    key={option.id}
                    className={`${isDefault ? "pt-2 pb-1" : "py-1"} ${hasDivider ? "border-b border-[var(--line)]" : ""} relative`}
                    onMouseEnter={() => onHoverProfile(option.id)}
                    onMouseLeave={() => {
                      onHoverProfile(null);
                      onMenuProfile(null);
                    }}
                  >
                    <div
                      className={`w-full flex items-center justify-between gap-2 px-4 py-2 rounded-md ${
                        isHovered ? (isDefault ? "bg-[rgb(var(--accent-rgb)/0.12)]" : "bg-[var(--bg-strong)]") : "bg-transparent"
                      }`}
                    >
                      <button
                        className={`flex-1 text-left ${isDefault ? "text-[var(--accent)] text-sm font-medium" : "text-white font-semibold"}`}
                        onClick={() => {
                          onSelectProfile(option.id);
                          onToggleOpen();
                        }}
                      >
                        {option.name}
                      </button>
                      <button
                        className={`h-8 w-8 rounded-md flex items-center justify-center text-gray-300 hover:text-white ${
                          isHovered ? "opacity-100" : "opacity-0 focus-visible:opacity-100"
                        }`}
                        onClick={e => {
                          e.stopPropagation();
                          onToggleOpen();
                          onOpenSettings(option.id);
                        }}
                        aria-label={t("settings.openForProfile").replace("{name}", () => option.name)}
                        title={t("settings.openForProfile").replace("{name}", () => option.name)}
                      >
                        <Settings size={15} />
                      </button>
                      {!isDefault && (
                        <button
                          className={`h-8 w-8 rounded-md flex items-center justify-center text-gray-300 ${
                            isHovered ? "opacity-100" : "opacity-0"
                          }`}
                          onClick={e => {
                            e.stopPropagation();
                            onMenuProfile(menuProfile === option.id ? null : option.id);
                          }}
                          aria-label={t("profile.menu.aria")}
                        >
                          <MoreHorizontal size={16} />
                        </button>
                      )}
                    </div>
                    <AnimatePresence>
                      {menuProfile === option.id && !isDefault && (
                        <motion.div
                          initial={{ opacity: 0, y: 2 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: 2 }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 w-40 bg-[var(--bg-raised)] border border-[var(--line)] rounded-md shadow-[0_10px_24px_rgba(0,0,0,0.35)] z-10"
                        >
                          <button
                            className="w-full text-left px-3 py-2 text-sm text-gray-200 hover:bg-[var(--bg-raised)]"
                            onClick={() => {
                              onShowCopyModal(option.id);
                              onMenuProfile(null);
                              onToggleOpen();
                            }}
                          >
                            {t("profile.menu.copy")}
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })
            )}
            <div className="flex items-center justify-between px-4 py-2.5 text-sm text-gray-300 border-t border-[var(--line)]">
              <div className="flex items-center gap-2 flex-1 text-gray-400">
                <Filter size={16} />
                <input
                  className="flex-1 bg-transparent outline-none text-gray-300 placeholder:text-gray-400"
                  placeholder={t("profile.filter.placeholder")}
                  value={filterText}
                  onChange={e => onFilterChange(e.target.value)}
                />
              </div>
              <button
                className="h-10 w-10 flex items-center justify-center rounded-sm border-transparent bg-transparent text-gray-200 hover:text-white"
                onClick={() => {
                  onToggleOpen();
                  onShowCreateConfig();
                }}
              >
                <Plus size={16} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
