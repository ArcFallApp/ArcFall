import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";
import { ipc } from "../../../lib/ipc";
import { useSettingsStore } from "../../../features/settings/useSettingsStore";
import type { Level } from "../../../features/settings/settingsModel";
import type { UrlRule, UrlRuleMatch } from "../../../lib/ipc/types";

type T = (key: string) => string;
type Rich = (key: string, options?: { values?: Record<string, string | number> }) => string;

/** The ready-made suggestion's sites (Rust's MUSIC_PRESET_PATTERNS, settings/url_rules.rs). */
const MUSIC_SITES = ["music.youtube.com", "soundcloud.com", "bandcamp.com"];
const TEST_DEBOUNCE_MS = 150;

const inputClass =
  "h-8 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--line-strong)] text-[13px] text-white placeholder:text-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]";
const selectClass =
  "h-8 max-w-[150px] px-2 rounded-md bg-[var(--bg-card)] border border-[var(--line-strong)] text-[12.5px] focus:outline-none focus:border-[var(--accent)] cursor-pointer";
const iconButton =
  "h-7 w-7 shrink-0 rounded-md flex items-center justify-center text-[var(--text-icon)] hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const smallButton = "h-8 px-3 rounded-md text-[12.5px] font-semibold";

/** Escape inside the panel closes only what it belongs to, not the settings window. */
const stopEscape = (e: React.KeyboardEvent) => {
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
};

/**
 * Smart Mode's rule list: the first enabled rule, from the top, whose text is in the link picks
 * the profile. Every change goes through Rust (useSettingsStore); a refusal is shown by the store.
 */
export function UrlRulesPanel({ t, rich, level }: { t: T; rich: Rich; level: Level }) {
  const view = useSettingsStore(s => s.view);
  if (!view) return null;
  const rules = view.urlRules;
  // Rust's preset adds a missing music site or rebinds one whose profile is gone; with neither left
  // the link would do nothing.
  const presetDone = MUSIC_SITES.every(site =>
    rules.some(
      r =>
        r.kind === "contains" && r.pattern.toLowerCase() === site && view.profiles.some(p => p.id === r.profileId)
    )
  );
  return (
    <div className="space-y-3">
      {rules.length === 0 ? (
        <PresetCard t={t} rich={rich} />
      ) : (
        <div className="space-y-1.5">
          {rules.map((rule, i) => (
            <RuleRow key={rule.id} rule={rule} first={i === 0} last={i === rules.length - 1} t={t} rich={rich} level={level} />
          ))}
        </div>
      )}
      <AddRuleForm t={t} level={level} />
      <TestField t={t} rich={rich} />
      {rules.length > 0 && !presetDone && (
        <button
          type="button"
          onClick={() => void useSettingsStore.getState().addMusicPreset()}
          className="text-[12.5px] text-[var(--accent-text)] hover:underline"
        >
          {t("settings.rules.preset.link")}
        </button>
      )}
    </div>
  );
}

function RuleRow({ rule, first, last, t, rich, level }: { rule: UrlRule; first: boolean; last: boolean; t: T; rich: Rich; level: Level }) {
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [label, setLabel] = useState(rule.label);
  const [pattern, setPattern] = useState(rule.pattern);
  const store = useSettingsStore.getState;
  // Below Expert a regex rule keeps its pattern; its label stays editable.
  const regexLocked = rule.kind === "regex" && level < 3;
  const profileMissing = !profiles.some(p => p.id === rule.profileId);
  const name = rule.label || rule.pattern;

  const startEdit = () => {
    setConfirming(false);
    setLabel(rule.label);
    setPattern(rule.pattern);
    setEditing(true);
  };
  // On a refusal the fields stay open with what was typed; the store shows Rust's reason.
  const save = async () => {
    if (await store().updateRule(rule.id, regexLocked ? { label } : { label, pattern })) setEditing(false);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void save();
    if (e.key === "Escape") {
      stopEscape(e);
      setEditing(false);
    }
  };

  return (
    <div
      data-testid={`rule-row-${rule.id}`}
      className={`flex items-center gap-2.5 min-h-[44px] px-3 py-1.5 rounded-lg bg-[var(--bg-raised)] border border-[var(--line-strong)] ${
        rule.enabled ? "" : "opacity-60"
      }`}
    >
      <input
        type="checkbox"
        data-testid={`rule-enabled-${rule.id}`}
        aria-label={rich("settings.rules.enabled", { values: { name } })}
        checked={rule.enabled}
        onChange={() => void store().updateRule(rule.id, { enabled: !rule.enabled })}
        className="accent-[var(--accent)] shrink-0"
      />
      {editing ? (
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <input
            autoFocus={regexLocked}
            aria-label={t("settings.rules.label")}
            placeholder={t("settings.rules.add.label")}
            value={label}
            maxLength={60}
            onChange={e => setLabel(e.target.value)}
            onKeyDown={keys}
            className={`${inputClass} w-[30%] min-w-0`}
          />
          <input
            autoFocus={!regexLocked}
            readOnly={regexLocked}
            title={regexLocked ? t("settings.rules.regexLocked") : undefined}
            aria-label={t("settings.rules.pattern")}
            value={pattern}
            maxLength={300}
            onChange={e => setPattern(e.target.value)}
            onKeyDown={keys}
            className={`${inputClass} flex-1 min-w-0 font-mono ${regexLocked ? "opacity-60 cursor-not-allowed" : ""}`}
          />
          <button type="button" onClick={() => void save()} className={`${smallButton} bg-[var(--accent-fill)] text-white hover:brightness-110`}>
            {t("settings.rules.save")}
          </button>
          <button type="button" onClick={() => setEditing(false)} className={`${smallButton} text-gray-300 hover:text-white`}>
            {t("settings.rules.cancel")}
          </button>
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex items-baseline gap-2">
          <span className="truncate text-[13.5px] font-semibold text-white">{name}</span>
          {rule.label && rule.label !== rule.pattern && <span className="truncate font-mono text-[12px] text-[var(--text-muted)]">{rule.pattern}</span>}
          {rule.kind === "regex" && (
            <span className="shrink-0 px-1.5 h-[18px] inline-flex items-center rounded text-[10.5px] font-bold text-[var(--text-menu)] bg-white/10">
              {t("settings.rules.regexTag")}
            </span>
          )}
        </div>
      )}
      {!editing && confirming && (
        <>
          <span className="shrink-0 text-[12.5px] text-[var(--warn-soft)]">{rich("settings.rules.deleteConfirm", { values: { name } })}</span>
          <button
            type="button"
            data-testid={`rule-delete-yes-${rule.id}`}
            onClick={() => {
              setConfirming(false);
              void store().removeRule(rule.id);
            }}
            className={`${smallButton} bg-[var(--err-fill)] text-white hover:brightness-110`}
          >
            {t("settings.rules.deleteYes")}
          </button>
          <button type="button" onClick={() => setConfirming(false)} className={`${smallButton} text-gray-300 hover:text-white`}>
            {t("settings.rules.cancel")}
          </button>
        </>
      )}
      {!editing && !confirming && (
        <>
          <select
            data-testid={`rule-profile-${rule.id}`}
            aria-label={t("settings.rules.profile")}
            value={profileMissing ? "" : rule.profileId}
            onChange={e => e.target.value && void store().updateRule(rule.id, { profileId: e.target.value })}
            className={`${selectClass} ${profileMissing ? "text-[var(--err-text)]" : "text-white"}`}
          >
            {profileMissing && (
              <option value="" disabled>
                {t("settings.rules.noProfile")}
              </option>
            )}
            {profiles.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid={`rule-edit-${rule.id}`}
            title={t("settings.rules.edit")}
            aria-label={t("settings.rules.edit")}
            onClick={startEdit}
            className={iconButton}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            data-testid={`rule-up-${rule.id}`}
            disabled={first}
            title={t("settings.rules.up")}
            aria-label={t("settings.rules.up")}
            onClick={() => void store().moveRule(rule.id, true)}
            className={iconButton}
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            data-testid={`rule-down-${rule.id}`}
            disabled={last}
            title={t("settings.rules.down")}
            aria-label={t("settings.rules.down")}
            onClick={() => void store().moveRule(rule.id, false)}
            className={iconButton}
          >
            <ArrowDown size={14} />
          </button>
          <button
            type="button"
            data-testid={`rule-delete-${rule.id}`}
            title={t("settings.rules.delete")}
            aria-label={t("settings.rules.delete")}
            onClick={() => setConfirming(true)}
            className={`${iconButton} hover:text-[var(--err-text)]`}
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  );
}

function AddRuleForm({ t, level }: { t: T; level: Level }) {
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const activeId = useSettingsStore(s => s.view?.activeProfileId ?? "");
  const [pattern, setPattern] = useState("");
  const [label, setLabel] = useState("");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [regex, setRegex] = useState(false);
  // Until the user picks one: the active profile (or the first, if the pick was deleted).
  const chosen = profiles.some(p => p.id === profileId) ? profileId! : activeId;

  // One add at a time: a second Enter before Rust answers would only come back as a duplicate.
  const adding = useRef(false);
  const add = async () => {
    if (adding.current) return;
    adding.current = true;
    try {
      const kind = regex && level >= 3 ? "regex" : "contains";
      if (await useSettingsStore.getState().addRule({ label, pattern, kind, profileId: chosen })) {
        setPattern("");
        setLabel("");
      }
    } finally {
      adding.current = false;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 rounded-lg border border-dashed border-[var(--line-strong)]">
      <input
        aria-label={t("settings.rules.add.pattern")}
        placeholder={t("settings.rules.add.pattern")}
        value={pattern}
        maxLength={300}
        onChange={e => setPattern(e.target.value)}
        onKeyDown={e => e.key === "Enter" && pattern.trim() && void add()}
        className={`${inputClass} flex-1 min-w-[200px] ${regex && level >= 3 ? "font-mono" : ""}`}
      />
      <input
        aria-label={t("settings.rules.add.label")}
        placeholder={t("settings.rules.add.label")}
        value={label}
        maxLength={60}
        onChange={e => setLabel(e.target.value)}
        className={`${inputClass} w-[150px]`}
      />
      <select aria-label={t("settings.rules.profile")} value={chosen} onChange={e => setProfileId(e.target.value)} className={`${selectClass} text-white`}>
        {profiles.map(p => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {level >= 3 && (
        <label className="flex items-center gap-1.5 text-[12.5px] text-gray-300 cursor-pointer">
          <input type="checkbox" checked={regex} onChange={() => setRegex(r => !r)} className="accent-[var(--accent)]" />
          {t("settings.rules.add.regex")}
        </label>
      )}
      <button
        type="button"
        disabled={!pattern.trim()}
        onClick={() => void add()}
        className={`${smallButton} text-[var(--accent-text)] hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        {t("settings.rules.add.button")}
      </button>
    </div>
  );
}

/** Asks Rust which rule a link would use, with Smart Mode on or off. */
function TestField({ t, rich }: { t: T; rich: Rich }) {
  const rules = useSettingsStore(s => s.view?.urlRules);
  const profiles = useSettingsStore(s => s.view?.profiles);
  const [url, setUrl] = useState("");
  // Kept with the link it answers, so a new link never shows the previous link's answer.
  const [result, setResult] = useState<{ url: string; match: UrlRuleMatch | null } | null>(null);
  const shown = result?.url === url ? result : null;

  useEffect(() => {
    if (!url.trim()) {
      setResult(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      ipc
        .matchUrlRule({ url, ignoreSwitch: true })
        .then(match => {
          if (current) setResult({ url, match });
        })
        .catch(() => {
          if (current) setResult(null);
        });
    }, TEST_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [url, rules, profiles]);

  return (
    <div className="space-y-1.5">
      <input
        aria-label={t("settings.rules.test.label")}
        placeholder={t("settings.rules.test.label")}
        value={url}
        onChange={e => setUrl(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape" && url) {
            stopEscape(e);
            setUrl("");
          }
        }}
        className={`${inputClass} w-full`}
      />
      {shown && (
        <p className={`text-[12.5px] ${shown.match ? "text-[var(--accent-text)]" : "text-[var(--text-icon)]"}`}>
          {shown.match
            ? rich("settings.rules.test.hit", {
                values: { label: shown.match.label || shown.match.pattern, profile: shown.match.profileName }
              })
            : t("settings.rules.test.miss")}
        </p>
      )}
    </div>
  );
}

function PresetCard({ t, rich }: { t: T; rich: Rich }) {
  return (
    <div className="flex items-start gap-3 px-3.5 py-3 rounded-lg bg-[rgb(var(--accent-rgb)/0.06)] border border-[rgb(var(--accent-rgb)/0.25)]">
      <div className="flex-1 min-w-0">
        <div className="text-[13.5px] font-semibold text-white">{t("settings.rules.preset.title")}</div>
        <div className="mt-0.5 font-mono text-[12px] text-[var(--text-icon)]">{MUSIC_SITES.join(" · ")}</div>
        <div className="mt-1 text-[12px] text-[var(--text-muted)]">
          {rich("settings.rules.preset.desc", { values: { name: t("smart.preset.profileName") } })}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void useSettingsStore.getState().addMusicPreset()}
        className={`${smallButton} shrink-0 bg-[var(--accent-fill)] text-white hover:brightness-110`}
      >
        {t("settings.rules.preset.add")}
      </button>
    </div>
  );
}
