import type { ReactNode } from "react";
import type { RowDef } from "../../features/settings/settingsModel";

// Label colours from the approved draft. Label texts are upper case in the dictionaries: CSS
// upper-casing would turn Turkish i into I instead of İ.
// Scope and level labels are tinted pills (a faint fill and ring in their colour, the text in
// it); the yt-dlp flag and "soon" keep a filled background.
const TAG = {
  flag: "linear-gradient(90deg,var(--tag-flag-a),var(--tag-flag-b))",
  soon: "var(--bg-strong)"
};
const TINT = {
  advanced: "var(--tag-advanced)",
  expert: "var(--tag-expert)",
  allProfiles: "var(--tag-all)"
};

function Tag({ background, tint, children, mono }: { background?: string; tint?: string; children: ReactNode; mono?: boolean }) {
  const style = tint
    ? {
        color: tint,
        background: `color-mix(in srgb, ${tint} 16%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tint} 45%, transparent)`
      }
    : { background };
  return (
    <span
      className={`inline-flex items-center h-4 px-[7px] rounded-full text-[9px] font-bold tracking-[0.04em] ${
        tint ? "" : "text-white"
      } ${mono ? "font-mono" : ""}`}
      style={style}
    >
      {children}
    </span>
  );
}

function DangerIcon({ label }: { label: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" style={{ stroke: "var(--warn)" }} strokeWidth="2.2" role="img" aria-label={label}>
      <path d="M12 3 2 20h20L12 3z" />
      <path d="M12 10v4M12 17.5v.5" />
    </svg>
  );
}

export function SettingsRow({
  row,
  t,
  showFlag,
  where,
  action,
  below,
  note,
  children
}: {
  row: RowDef;
  t: (key: string) => string;
  showFlag: boolean;
  /** "· <section>" beside the title in search results. */
  where?: string;
  /** Extra button under the text, e.g. "Switch to Advanced". */
  action?: ReactNode;
  /** Full-width content under the row, e.g. the profile list. */
  below?: ReactNode;
  /** Why the row has no effect with the other values; the row is dimmed but stays editable. */
  note?: string | null;
  children?: ReactNode;
}) {
  return (
    <div
      data-row={row.id}
      data-inactive={note ? true : undefined}
      className={`flex gap-7 items-start py-4 border-b border-[var(--line-strong)] ${row.danger ? "pl-3.5" : row.needs ? "pl-6" : ""} ${note ? "opacity-60" : ""}`}
      style={row.danger ? { boxShadow: "inset 3px 0 0 var(--warn)" } : undefined}
    >
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {row.danger && <DangerIcon label={t("settings.window.danger")} />}
          <span className="text-[14px] font-semibold text-white">{t(row.titleKey)}</span>
          {where && <span className="text-[12px] text-[var(--text-icon)]">· {where}</span>}
          {showFlag && row.flag && (
            <Tag background={TAG.flag} mono>
              {row.flag}
            </Tag>
          )}
          {row.level === 2 && <Tag tint={TINT.advanced}>{t("settings.tag.advanced")}</Tag>}
          {row.level === 3 && <Tag tint={TINT.expert}>{t("settings.tag.expert")}</Tag>}
          {row.scope === "app" && <Tag tint={TINT.allProfiles}>{t("settings.tag.allProfiles")}</Tag>}
          {row.soon && <Tag background={TAG.soon}>{t("settings.tag.soon")}</Tag>}
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-icon)]">{t(row.descKey)}</p>
        {note && <p className="mt-1 text-[12px] font-semibold text-[var(--warn)]">{note}</p>}
        {action && <div className="mt-2">{action}</div>}
        {below && <div className="mt-3">{below}</div>}
      </div>
      {children && <div className="shrink-0 flex items-start">{children}</div>}
    </div>
  );
}
