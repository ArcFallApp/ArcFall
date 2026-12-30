// Screen 3: one row for ArcFall and one per selected tool, an overall bar and Cancel.
import { COMPONENT_LABEL, type ComponentKey, type Part } from "../api";
import { ComponentRow, type RowState } from "../components/ComponentRow";
import { GhostButton } from "../components/Controls";
import { t, type Lang } from "../i18n";

export type Rows = Partial<Record<Part, RowState>>;

const FINISHED = new Set(["done", "skipped", "error"]);

export function Installing({
  lang,
  components,
  rows,
  cancelling,
  onCancel,
}: {
  lang: Lang;
  components: ComponentKey[];
  rows: Rows;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const parts: Part[] = ["app", ...components];
  const finished = parts.filter((p) => FINISHED.has(rows[p]?.state ?? "waiting")).length;
  const componentsRunning = components.some((c) => !FINISHED.has(rows[c]?.state ?? "waiting"));
  return (
    <div className="absolute inset-x-[30px] bottom-6">
      <div className="mb-2.5 flex items-center justify-between">
        <div className="text-[20px] font-bold text-white">{t(lang, "installing.title")}</div>
        {components.length > 0 && (
          <GhostButton onClick={onCancel} disabled={cancelling || !componentsRunning}>
            {cancelling ? t(lang, "installing.cancelling") : t(lang, "installing.cancel")}
          </GhostButton>
        )}
      </div>
      {parts.map((p) => (
        <ComponentRow
          key={p}
          lang={lang}
          label={p === "app" ? "ArcFall" : COMPONENT_LABEL[p]}
          row={rows[p] ?? { state: "waiting" }}
          busyLabel={p === "app" ? t(lang, "state.installing") : undefined}
          errorText={p === "app" ? undefined : t(lang, "installing.componentError")}
        />
      ))}
      <div className="mt-3.5 h-[5px] overflow-hidden rounded-md bg-[var(--line-soft)]">
        <i
          className="block h-full bg-gradient-to-r from-[var(--accent)] to-[var(--accent-2)] transition-[width] duration-300"
          style={{ width: `${Math.round((finished / parts.length) * 100)}%` }}
        />
      </div>
    </div>
  );
}
