import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { NotificationCenter } from "../NotificationCenter";
import { ConfigModal } from "./ConfigModal";
import { ConfirmDeleteModal } from "./ConfirmDeleteModal";
import { CopyModal } from "./CopyModal";
import { DependencyModal, type DependencyModalProps } from "./DependencyModal";
import { WhatsNewModal } from "./WhatsNewModal";
import { AppUpdateModal } from "./AppUpdateModal";
import { FormatPickerHost } from "./FormatPickerModal";
import { SettingsWindow } from "../settings/SettingsWindow";
import { AddChannelModal } from "../follow/AddChannelModal";
import { PendingPrompt } from "../follow/PendingPrompt";

type Toast = {
  id: string;
  message: string;
  type: "success" | "error" | "warning";
  count?: number;
  durationMs?: number;
  placement?: "top" | "bottom";
};

type CopyModalState = {
  open: boolean;
  source: string;
  name: string;
};

interface AppModalsProps {
  profileToasts: Array<{ id: number; name: string }>;
  t: (key: string) => string;
  tRich: (key: string, options: { values: Record<string, string | number> }) => ReactNode;
  onDismissProfileToast: (id: number) => void;
  confirmId: string | null;
  onConfirmRemove: () => void;
  onCancelRemove: () => void;
  copyModal: CopyModalState;
  copyHelpOpen: boolean;
  copyInputFocused: boolean;
  onCloseCopyModal: () => void;
  onChangeCopyName: (value: string) => void;
  onToggleCopyHelp: () => void;
  onCopyFocus: () => void;
  onCopyBlur: () => void;
  onConfirmCopy: () => void;
  clipboardPromptOpen: boolean;
  onClipboardReject: () => void;
  onClipboardApprove: () => void;
  dependencyModal: Omit<DependencyModalProps, "t">;
  configModalOpen: boolean;
  newProfileName: string;
  newConfigFocused: boolean;
  onCloseConfigModal: () => void;
  onChangeNewProfileName: (value: string) => void;
  onConfigFocus: () => void;
  onConfigBlur: () => void;
  onCreateProfile: () => void;
  notifications: Toast[];
  onDismissNotification: (id: string) => void;
  clipboardEnabled: boolean;
  onToggleClipboard: () => void;
  /** The "Ask for format" window (shown while a link waits in the ask queue). */
  formatPicker: Omit<React.ComponentProps<typeof FormatPickerHost>, "layerAbove">;
}

export function AppModals({
  profileToasts,
  t,
  tRich,
  onDismissProfileToast,
  confirmId,
  onConfirmRemove,
  onCancelRemove,
  copyModal,
  copyHelpOpen,
  copyInputFocused,
  onCloseCopyModal,
  onChangeCopyName,
  onToggleCopyHelp,
  onCopyFocus,
  onCopyBlur,
  onConfirmCopy,
  clipboardPromptOpen,
  onClipboardReject,
  onClipboardApprove,
  dependencyModal,
  configModalOpen,
  newProfileName,
  newConfigFocused,
  onCloseConfigModal,
  onChangeNewProfileName,
  onConfigFocus,
  onConfigBlur,
  onCreateProfile,
  notifications,
  onDismissNotification,
  clipboardEnabled,
  onToggleClipboard,
  formatPicker
}: AppModalsProps) {
  return (
    <>
      <div className="fixed bottom-4 left-4 flex flex-col gap-2 z-50">
        <AnimatePresence>
          {profileToasts.map(toast => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, x: -30 }}
              animate={{ opacity: 1, x: 0, y: 0 }}
              exit={{ opacity: 0, x: -30 }}
              layout
              transition={{ duration: 0.18, ease: "easeOut" }}
              className="bg-[var(--bg-card)] border border-[var(--line)] rounded-lg shadow-[0_18px_32px_rgba(0,0,0,0.45)] px-4 py-3 text-left text-sm text-gray-200 flex items-start gap-3"
            >
              <div className="h-full">
                <div className="w-1 h-8 rounded-full bg-[var(--accent)]" />
              </div>
              <div className="flex-1">
                <div className="font-semibold text-white">{t("arcfall.configuration.loaded")}</div>
                <div className="text-[13px] text-gray-200"> {tRich("arcfall.configuration.loadDescription", { values: { name: toast.name } })} </div>
              </div>
              <button
                className="text-gray-400 hover:text-white mt-1"
                onClick={() => onDismissProfileToast(toast.id)}
              >
                &times;
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      <ConfirmDeleteModal confirmId={confirmId} onConfirm={onConfirmRemove} onCancel={onCancelRemove} />

      <CopyModal
        open={copyModal.open}
        source={copyModal.source}
        name={copyModal.name}
        copyHelpOpen={copyHelpOpen}
        copyInputFocused={copyInputFocused}
        onClose={onCloseCopyModal}
        onChangeName={onChangeCopyName}
        onToggleHelp={onToggleCopyHelp}
        onFocus={onCopyFocus}
        onBlur={onCopyBlur}
        onConfirm={onConfirmCopy}
      />

      {/* Before What's new: its Escape listener must run first (see useSettingsShortcut). */}
      <SettingsWindow clipboardEnabled={clipboardEnabled} onToggleClipboard={onToggleClipboard} />
      <WhatsNewModal />
      <AppUpdateModal />
      <AddChannelModal />
      <PendingPrompt />
      <FormatPickerHost {...formatPicker} layerAbove={clipboardPromptOpen || dependencyModal.open} />
      {/* After the settings window (same z-index, later wins): turning on the clipboard watcher in
          Settings asks for permission, and the dependency prompt must never hide behind it. */}
      {clipboardPromptOpen && (
        <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-[1px] flex items-center justify-center px-4">
          <div className="bg-[var(--bg-card)] border border-[var(--line)] rounded-lg shadow-[0_18px_40px_rgba(0,0,0,0.45)] w-full max-w-md p-5">
            <div className="text-white font-semibold text-lg mb-2">{t("modal.clipboard.title")}?</div>
            <div className="text-sm text-gray-300 mb-5">
              {t("modal.clipboard.subTitle")}
            </div>
            <div className="flex justify-end gap-3">
              <button
                className="px-4 py-2 rounded-md border border-[var(--line-strong)] bg-transparent text-gray-200 hover:bg-white/5"
                onClick={onClipboardReject}
              >
                {t("modal.clipboard.options.no")}
              </button>
              <button
                className="px-4 py-2 rounded-md bg-[var(--accent-fill)] text-white font-semibold hover:opacity-90"
                onClick={onClipboardApprove}
              >
                {t("modal.clipboard.options.yes")}
              </button>
            </div>
          </div>
        </div>
      )}

      <DependencyModal {...dependencyModal} t={t} />

      <ConfigModal
        open={configModalOpen}
        newProfileName={newProfileName}
        newConfigFocused={newConfigFocused}
        onClose={onCloseConfigModal}
        onChangeName={onChangeNewProfileName}
        onFocus={onConfigFocus}
        onBlur={onConfigBlur}
        onCreate={onCreateProfile}
      />

      <NotificationCenter toasts={notifications} onDismiss={onDismissNotification} />
    </>
  );
}

