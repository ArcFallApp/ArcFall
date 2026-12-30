import { useI18n } from "../../hooks/useI18n";

interface Props {
  confirmId: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDeleteModal({ confirmId, onConfirm, onCancel }: Props) {
  const {t} = useI18n();
  if (!confirmId) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 no-drag">
      <div className="bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-md p-6 space-y-4">
        <div className="text-lg font-semibold text-white"> {t("modal.delete.title")} </div>
        <div className="text-sm text-gray-300">{t("modal.delete.subTitle")}</div>
        <div className="flex justify-end gap-3">
          <button onClick={onCancel} className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30">
            {t("modal.delete.options.cancel")}
          </button>
          <button onClick={onConfirm} className="px-4 py-2 rounded-lg bg-[var(--err-fill)] text-white hover:brightness-110">
            {t("modal.delete.options.yes")}
          </button>
        </div>
      </div>
    </div>
  );
}
