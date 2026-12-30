import { t, type Lang } from "../i18n";
import type { StepState } from "../api";

export interface RowState {
  state: StepState;
  received?: number;
  total?: number;
}

const MB = 1024 * 1024;

function Icon({ state }: { state: StepState }) {
  if (state === "done") return <span className="text-[var(--ok)]">✓</span>;
  if (state === "error") return <span className="text-[var(--err)]">!</span>;
  if (state === "downloading" || state === "verifying") return <span className="text-[var(--accent)]">▶</span>;
  return <span className="text-gray-600">○</span>;
}

/** One line of the progress list: icon, name, bar while working, status text. */
export function ComponentRow({
  lang,
  label,
  row,
  errorText,
  busyLabel,
}: {
  lang: Lang;
  label: string;
  row: RowState;
  errorText?: string;
  /** Status text while working without byte counts (e.g. "installing" for the app). */
  busyLabel?: string;
}) {
  const working = row.state === "downloading" || row.state === "verifying";
  const pct = row.total ? Math.min(100, Math.round(((row.received ?? 0) / row.total) * 100)) : null;
  let status: string;
  if (row.state === "downloading" && row.total) {
    status = `${Math.round((row.received ?? 0) / MB)} / ${Math.round(row.total / MB)} MB`;
  } else if (row.state === "downloading" && busyLabel) {
    status = busyLabel;
  } else if (row.state === "error" && errorText) {
    status = errorText;
  } else {
    status = t(lang, `state.${row.state}`);
  }
  return (
    <div className="my-1.5 flex items-center gap-2.5 text-[13px]" data-part={label}>
      <span className="w-4 text-center">
        <Icon state={row.state} />
      </span>
      <b className={`w-28 font-medium ${row.state === "waiting" ? "text-gray-500" : "text-white"}`}>{label}</b>
      <div className="flex-1">
        {working && (
          <div className="h-1.5 overflow-hidden rounded-md bg-[var(--line-soft)]">
            <i
              className={`block h-full bg-gradient-to-r from-[var(--accent)] to-[var(--accent-2)] ${pct === null ? "w-1/3 animate-pulse" : ""}`}
              style={pct === null ? undefined : { width: `${pct}%` }}
            />
          </div>
        )}
      </div>
      <span className={`text-right text-[12.5px] ${row.state === "error" ? "w-72 text-[var(--err-text)]" : "w-28 text-gray-400"}`}>
        {status}
      </span>
    </div>
  );
}
