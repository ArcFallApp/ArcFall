import { AnimatePresence, motion } from "framer-motion";
import { HelpCircle } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";

interface Props {
  open: boolean;
  source: string;
  name: string;
  copyHelpOpen: boolean;
  copyInputFocused: boolean;
  onClose: () => void;
  onChangeName: (value: string) => void;
  onToggleHelp: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onConfirm: () => void;
}

/** The copy's name: what the user typed, or the suggestion the empty box shows. */
export function copyName(typed: string, source: string): string {
  return typed.trim() || `${source}-copy`;
}

export function CopyModal({
  open,
  source,
  name,
  copyHelpOpen,
  copyInputFocused,
  onClose,
  onChangeName,
  onToggleHelp,
  onFocus,
  onBlur,
  onConfirm
}: Props) {
  const { t, tRich } = useI18n();
  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-start justify-center z-50 no-drag overflow-y-auto"
          onClick={onClose}
        >
          <div
            className="bg-[var(--bg-field)] border border-[var(--line)] rounded-xl shadow-[0_18px_36px_rgba(0,0,0,0.55)] w-full max-w-xl mx-4 mt-10 p-5 space-y-4"
            onClick={e => e.stopPropagation()}
          >
            {/* <div className="text-sm font-semibold text-white">Create a copy of {source}</div> */}
            <div className="text-sm font-semibold text-white"> {tRich("modal.copy.title", { values: { source } })}</div>
            <div className="flex items-center gap-3">
              <motion.div
                className="flex-1 h-11 rounded-md bg-[var(--bg-field)] px-3 flex items-center border"
                // The glow is a CSS transition: framer-motion cannot mix a shadow that holds var().
                style={{
                  borderColor: "rgba(0,0,0,0)",
                  boxShadow: copyInputFocused ? "0 0 0 1px rgb(var(--accent-rgb)/0.35)" : "0 0 0 0 transparent",
                  transition: "box-shadow 0.16s ease-out"
                }}
                animate={{ borderColor: copyInputFocused ? "var(--accent)" : "rgba(0,0,0,0)" }}
                transition={{ duration: 0.16, ease: "easeOut" }}
              >
                <input
                  className="flex-1 bg-transparent outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  placeholder={`${source}-copy`}
                  value={name}
                  onFocus={onFocus}
                  onBlur={onBlur}
                  onChange={e => onChangeName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") onConfirm();
                  }}
                />
                <button
                  className={`h-8 w-8 rounded-md flex items-center justify-center ${copyHelpOpen ? "border border-[var(--accent)] text-white" : "border border-transparent text-gray-300"
                    } hover:border-[var(--accent)] hover:text-white`}
                  aria-label={t("modal.copy.help")}
                  onClick={onToggleHelp}
                >
                  <HelpCircle size={16} />
                </button>
              </motion.div>
              <motion.button
                onClick={onConfirm}
                className="px-5 py-2 rounded-md font-semibold text-white cursor-pointer bg-[var(--accent-fill)]"
              >
                {t("modal.copy.button.create")}
              </motion.button>
            </div>
            <AnimatePresence>
              {copyHelpOpen && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 6 }}
                  transition={{ duration: 0.16, ease: "easeOut" }}
                  className="text-xs text-[var(--text-icon)] leading-relaxed space-y-3"
                >
                  <p>
                    {t("modal.copy.help.t1")}
                  </p>
                  <p>
                    {t("modal.copy.help.t2")}
                  </p>
                  <p>
                    {t("modal.copy.help.t3")}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      )}
    </AnimatePresence>
  );
}
