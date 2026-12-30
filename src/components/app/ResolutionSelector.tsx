import { AnimatePresence, motion } from "framer-motion";
import { RefObject } from "react";
import { ChevronDown, CheckCheck } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";

interface ResolutionOption {
  label: string;
  value: string;
}

interface Props {
  quality: string;
  audioOnly: boolean;
  resolutionOpen: boolean;
  resolutionListOpen: boolean;
  onToggleOpen: () => void;
  onToggleList: () => void;
  onToggleAudioOnly: () => void;
  onSelect: (value: string) => void;
  options: ResolutionOption[];
  labelDisplay: string;
  labelFull: string;
  resolutionRef: RefObject<HTMLDivElement>;
}

export function ResolutionSelector({
  quality,
  audioOnly,
  resolutionOpen,
  resolutionListOpen,
  onToggleOpen,
  onToggleList,
  onToggleAudioOnly,
  onSelect,
  options,
  labelDisplay,
  labelFull,
  resolutionRef
}: Props) {
  const { t } = useI18n();
  const isAudioOnly = audioOnly;
  return (
    <div className="relative pr-1" ref={resolutionRef}>
      <button
        onClick={onToggleOpen}
        className="px-2 py-2 rounded-md text-[var(--accent)] text-sm bg-transparent flex items-center justify-center min-w-[64px] max-w-[150px] whitespace-nowrap"
        title={labelFull}
      >
        <span className="truncate">{labelDisplay}</span>
      </button>
      <AnimatePresence>
        {resolutionOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="absolute right-0 mt-3 w-[520px] bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_36px_rgba(0,0,0,0.55)] z-40 p-5 space-y-5 text-left"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="text-[15px] font-semibold text-white">{t("resolution.audioOnly.title")}</div>
                <p className="text-xs text-gray-300 leading-relaxed">
                  {t("resolution.audioOnly.description")}
                </p>
              </div>
              <button
                onClick={onToggleAudioOnly}
                className={`relative h-6 w-11 rounded-full transition ${audioOnly ? "bg-[var(--accent)]" : "bg-[var(--line)]"}`}
                aria-label={t("resolution.audioOnly.title")}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition ${audioOnly ? "translate-x-5" : ""
                    }`}
                />
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-semibold text-white">{t("resolution.format.title")}</div>
              <p className="text-xs text-gray-300">{t("resolution.format.description")}</p>
              <div className="mt-2 space-y-2">
                <div className="relative">
                  <button
                    onClick={() => {
                      if (isAudioOnly) return;
                      onToggleList();
                    }}
                    disabled={isAudioOnly}
                    className={`w-full h-11 px-3 rounded-lg border bg-[var(--bg-card)] text-white flex items-center justify-between gap-2 transition-all duration-150 ${isAudioOnly ? "opacity-60 cursor-not-allowed" : ""
                      }`}
                    style={{
                      borderColor: resolutionListOpen ? "var(--accent)" : "var(--line-strong)",
                      boxShadow: resolutionListOpen ? "0 0 0 1px rgb(var(--accent-rgb)/0.35)" : "none"
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <CheckCheck size={14} className="text-[var(--accent)]" />
                      <span className="truncate text-sm">{labelFull}</span>
                    </div>
                    <ChevronDown
                      size={14}
                      className={`text-[var(--accent)] transition-transform ${resolutionListOpen ? "rotate-180" : ""}`}
                    />
                  </button>
                  <AnimatePresence>
                    {resolutionListOpen && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        className="absolute top-full left-0 right-0 mt-2 bg-[var(--bg-raised)] border border-[var(--line-strong)] rounded-lg shadow-[0_18px_36px_rgba(0,0,0,0.45)] max-h-80 overflow-y-auto z-50"
                      >
                        {options.map(opt => (
                          <button
                            key={opt.value}
                            onClick={() => {
                              onSelect(opt.value);
                              onToggleList();
                            }}
                            className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left hover:bg-white/5 ${quality === opt.value ? "text-[var(--accent)]" : "text-gray-200"
                              }`}
                          >
                            {quality === opt.value && <CheckCheck size={14} className="text-[var(--accent)]" />}
                            <span className="truncate">{opt.label}</span>
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
