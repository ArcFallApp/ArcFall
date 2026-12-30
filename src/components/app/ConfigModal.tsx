import { AnimatePresence, motion } from "framer-motion";
import { useI18n } from "../../hooks/useI18n";

interface Props {
  open: boolean;
  newProfileName: string;
  newConfigFocused: boolean;
  onClose: () => void;
  onChangeName: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onCreate: () => void;
}

export function ConfigModal({ open, newProfileName, newConfigFocused, onClose, onChangeName, onFocus, onBlur, onCreate }: Props) {
  const {t} = useI18n();
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -12 }}
          className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-start justify-center pt-16 z-50 no-drag"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ type: "spring", stiffness: 240, damping: 22 }}
            className="bg-[var(--bg-field)] border border-[var(--line)] rounded-xl shadow-[0_18px_36px_rgba(0,0,0,0.55)] w-full max-w-lg mx-4 p-4 space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="text-sm font-semibold text-white mb-3">{t("modal.config.title")}</div>
            <div className="flex items-center gap-3">
              <motion.div
                className="flex-1 h-11 rounded-md px-3 flex items-center bg-[var(--bg-field)] border"
                initial={false}
                // The glow is a CSS transition: framer-motion cannot mix a shadow that holds var().
                style={{
                  boxShadow: newConfigFocused ? "0 0 0 1px rgb(var(--accent-rgb)/0.4)" : "0 0 0 0 transparent",
                  transition: "box-shadow 0.18s ease-out"
                }}
                animate={{
                  borderColor: newConfigFocused ? "var(--accent)" : "var(--line)"
                }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                <input
                  className="flex-1 bg-transparent outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  placeholder={t("modal.config.subtitle")}
                  value={newProfileName}
                  onFocus={onFocus}
                  onBlur={onBlur}
                  onChange={e => onChangeName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") onCreate();
                  }}
                />
              </motion.div>
              <motion.button
                onClick={onCreate}
                disabled={!newProfileName.trim()}
                className="px-4 py-2 rounded-md font-semibold text-white disabled:cursor-not-allowed"
                animate={
                  newProfileName.trim()
                    ? { backgroundColor: "var(--accent-fill)", scale: 1 }
                    : { backgroundColor: "var(--line)", scale: 0.99 }
                }
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                {t("modal.config.button")}
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
