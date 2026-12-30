import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, Search, X } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { useSettingsShortcut } from "../../hooks/useSettingsShortcut";
import { useEscapeToClose, useFocusTrap } from "../../hooks/useSettingsLayer";
import { useMenuStore } from "../../store/useMenu";
import { selectEditingProfile, useSettingsStore } from "../../features/settings/useSettingsStore";
import {
  ROWS,
  SECTIONS,
  hiddenChangedCount,
  inactiveNote,
  waitingFor,
  flagOf,
  levelOf,
  rowsFor,
  searchRows,
  settingsLevelOf,
  showFlag,
  visibleSections,
  type Level,
  type RowDef,
  type SectionId
} from "../../features/settings/settingsModel";
import { FileNameEditor } from "../fileName/FileNameEditor";
import { NO_PROFILE_SECRETS, type AppSettingsPatch, type ProfilePatch } from "../../lib/ipc/types";
import { SettingsRow } from "./SettingsRow";
import { FileControl, MultiSelectControl, PathControl, SecretControl, SelectControl, Switch, TextControl } from "./controls";
import { ExportProfiles, ImportProfiles, ManageProfiles } from "./sections/ProfilesSection";
import { UrlRulesPanel } from "./sections/UrlRulesPanel";
import { ImportPreviewDialog } from "./sections/ImportPreviewDialog";
import { LicenseButton, LicenseText, ProjectLink, VersionInfo } from "./sections/AboutSection";

interface Props {
  /** The clipboard watcher lives in App's state; the row uses App's own on/off toggle. */
  clipboardEnabled: boolean;
  onToggleClipboard: () => void;
}

const LEVELS: Level[] = [1, 2, 3];

export function SettingsWindow({ clipboardEnabled, onToggleClipboard }: Props) {
  useSettingsShortcut();
  const { t, rich } = useI18n();
  const open = useSettingsStore(s => s.open);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, open);
  const view = useSettingsStore(s => s.view);
  const editing = useSettingsStore(selectEditingProfile);
  const storedSection = useSettingsStore(s => s.section);
  const query = useSettingsStore(s => s.query);
  const dangerPending = useSettingsStore(s => s.dangerPending);
  const autoStart = useMenuStore(s => s.autoStart);
  const systemReducedMotion = useReducedMotion();
  const [licenseOpen, setLicenseOpen] = useState(false);
  const store = useSettingsStore.getState;

  const app = view?.app ?? null;
  const level: Level = app ? levelOf(app.settingsLevel) : 1;
  const reduceMotion = Boolean(app?.reduceMotion || systemReducedMotion);
  const sections = useMemo(() => visibleSections(level), [level]);
  // A section the level no longer shows falls back to the first one that is shown.
  const section: SectionId = sections.includes(storedSection) ? storedSection : sections[0];
  const searching = query.trim().length > 0;
  const results = useMemo(() => (searching ? searchRows(query, level, t) : []), [searching, query, level, t]);

  if (!view || !app || !editing) {
    return null;
  }

  const levelName = (l: Level) => t(`settings.level.${l}`);
  const switchLevelButton = (to: Level) => (
    <button
      type="button"
      onClick={() => void store().updateApp({ settingsLevel: settingsLevelOf(to) })}
      className="h-8 px-3 rounded-md border border-[var(--line-strong)] text-[12.5px] font-semibold text-white hover:bg-white/5"
    >
      {rich("settings.window.switchLevel", { values: { level: levelName(to) } })}
    </button>
  );

  const updateProfile = (patch: ProfilePatch) => store().updateProfile(editing.id, patch);
  const updateApp = (patch: AppSettingsPatch) => store().updateApp(patch);
  const refusal = (ok: boolean) => (ok ? null : store().error ?? t("settings.errors.saveFailed"));

  const optionsOf = (row: RowDef) => (row.options ?? []).map(o => ({ value: o.value, label: t(o.labelKey) }));

  /** The control on the right of a row. */
  const control = (row: RowDef): ReactNode => {
    const label = t(row.titleKey);
    switch (row.id) {
      case "exportProfiles":
        return <ExportProfiles t={t} />;
      case "importProfiles":
        return <ImportProfiles t={t} />;
      case "version":
        return <VersionInfo t={t} rich={rich} />;
      case "project":
        return <ProjectLink t={t} />;
      case "license":
        return <LicenseButton t={t} open={licenseOpen} onToggle={() => setLicenseOpen(o => !o)} />;
    }
    if (row.soon) {
      if (row.kind === "switch") return <Switch label={label} checked={false} disabled onChange={() => {}} />;
      if (row.kind === "select") return <SelectControl label={label} value={row.options?.[0]?.value ?? ""} options={optionsOf(row)} disabled onChange={() => {}} />;
      if (row.kind === "path") return <PathControl label={label} value="" buttonLabel={t("settings.window.chooseFolder")} disabled onPick={() => {}} />;
      return null;
    }
    if (row.scope === "app") {
      if (row.id === "startWithWindows")
        return <Switch label={label} checked={autoStart} onChange={() => void useMenuStore.getState().toggleAutoStart()} />;
      if (row.id === "clipboardWatch") return <Switch label={label} checked={clipboardEnabled} onChange={onToggleClipboard} />;
      if (row.id === "language")
        return (
          <SelectControl
            label={label}
            value={app.language}
            options={optionsOf(row)}
            onChange={v => useMenuStore.getState().setLanguage(v === "turkish" ? "turkish" : "english")}
          />
        );
      if (!row.field) return null;
      const value = (app as Record<string, unknown>)[row.field];
      // A row under a switch (the decorations under the main one) waits for that switch.
      const off = waitingFor(row, app as Record<string, unknown>) !== null;
      if (row.kind === "switch")
        return <Switch label={label} checked={Boolean(value)} disabled={off} onChange={v => void updateApp({ [row.field!]: v })} />;
      if (row.kind === "select")
        return (
          <SelectControl
            label={label}
            value={value as string | number}
            options={optionsOf(row)}
            disabled={off}
            onChange={v => void updateApp({ [row.field!]: typeof value === "number" ? Number(v) : v })}
          />
        );
      return null;
    }
    const settings = editing.settings as Record<string, unknown>;
    if (row.dangerField) {
      // Written only through Rust, which asks in its own window first; the row waits meanwhile.
      const field = row.dangerField;
      const busy = dangerPending.includes(`${editing.id}:${field}`);
      const write = async (value: string | boolean) => {
        const outcome = await store().setDanger(editing.id, field, value);
        return outcome === "saved" ? null : outcome === "cancelled" ? false : refusal(false);
      };
      if (row.kind === "switch")
        return <Switch label={label} checked={Boolean(settings[field])} disabled={busy} onChange={v => void write(v)} />;
      return (
        <TextControl
          // Another profile's value is another field (no draft carried across).
          key={`${editing.id}:${field}`}
          label={label}
          value={String(settings[field] ?? "")}
          busy={busy}
          onCommit={write}
        />
      );
    }
    switch (row.kind) {
      case "switch":
        return (
          <Switch
            label={label}
            checked={Boolean(settings[row.field!])}
            // Browser cookies cannot be on without a browser: choose one in the row above first.
            disabled={row.id === "browserCookiesOn" && settings.cookiesBrowser === "none"}
            onChange={v => void updateProfile({ [row.field!]: v })}
          />
        );
      case "select":
        return (
          <SelectControl
            label={label}
            value={settings[row.field!] as string}
            options={optionsOf(row)}
            onChange={v => void updateProfile({ [row.field!]: v })}
          />
        );
      case "text":
        return (
          <TextControl
            label={label}
            value={String(settings[row.field!] ?? "")}
            onCommit={async v => refusal(await updateProfile({ [row.field!]: v }))}
          />
        );
      case "secret": {
        const field = row.secret!;
        const secrets = view.secrets[editing.id] ?? NO_PROFILE_SECRETS;
        const state = secrets[field];
        // A proxy may carry a user name and password, so it is hidden while typed like a password.
        const masked = field !== "username";
        const shown =
          field === "proxy" ? secrets.proxyDisplay : field === "username" ? secrets.usernameText : `●●●● ${t("settings.secret.saved")}`;
        const save = async (value: string) => refusal(await store().setSecret(editing.id, field, value));
        return (
          <SecretControl
            // A new profile in the window starts with a closed, empty field.
            key={`${editing.id}:${field}`}
            label={label}
            state={state}
            shown={shown}
            masked={masked}
            multiline={row.multiline}
            // yt-dlp sends the password only together with a user name, and ArcFall sends a user name
            // only together with a password.
            warning={
              state === "none"
                ? null
                : field === "password" && secrets.username === "none"
                  ? t("settings.secret.usernameMissing")
                  : field === "username" && secrets.password === "none"
                    ? t("settings.secret.passwordMissing")
                    : null
            }
            texts={{
              change: t("settings.secret.change"),
              clear: t("settings.secret.clear"),
              unreadable: t("settings.secret.unreadable"),
              showLabel: t("settings.password.show"),
              hideLabel: t("settings.password.hide")
            }}
            onSave={save}
            onClear={() => save("")}
          />
        );
      }
      case "file": {
        const which = row.field === "archiveFile" ? "archiveFile" : "cookieFile";
        return (
          <FileControl
            label={label}
            value={editing.settings[which]}
            placeholder={t(which === "archiveFile" ? "settings.file.archiveDefault" : "settings.file.none")}
            chooseLabel={t("settings.file.choose")}
            clearLabel={t("settings.file.clear")}
            onPick={() => void store().pickFile(editing.id, which)}
            onClear={() => void store().clearFile(editing.id, which)}
          />
        );
      }
      case "multiselect": {
        // The two SponsorBlock lists never share a category: one patch moves it across.
        const field = row.field as "sponsorBlockRemove" | "sponsorBlockMark";
        const other = field === "sponsorBlockRemove" ? "sponsorBlockMark" : "sponsorBlockRemove";
        return (
          <MultiSelectControl
            label={label}
            options={optionsOf(row).map(o => ({ value: String(o.value), label: o.label }))}
            value={editing.settings[field]}
            onChange={v => {
              const next = v as NonNullable<ProfilePatch["sponsorBlockMark"]>;
              void updateProfile({ [field]: next, [other]: editing.settings[other].filter(c => !next.includes(c)) });
            }}
          />
        );
      }
      case "path":
        return (
          <PathControl
            label={label}
            value={editing.settings.outputDir ?? ""}
            buttonLabel={t("settings.window.chooseFolder")}
            onPick={() => void store().chooseOutputDir(editing.id)}
          />
        );
      case "template":
        // The editor is full width, under the row (`below`).
        return null;
      default:
        return null;
    }
  };

  /** The row with the yt-dlp option its current values send (profile rows only). */
  const shownRow = (row: RowDef): RowDef => (row.scope === "profile" ? { ...row, flag: flagOf(row, editing.settings) } : row);

  const noteOf = (row: RowDef): string | null => {
    if (row.scope !== "profile") {
      const waits = waitingFor(row, app as Record<string, unknown>);
      return waits ? t(`settings.needs.${waits}`) : null;
    }
    const key = inactiveNote(row.id, editing.settings);
    return key ? t(key) : null;
  };

  /** Full-width content under a row. */
  const below = (row: RowDef): ReactNode => {
    if (row.id === "manageProfiles") return <ManageProfiles t={t} rich={rich} />;
    if (row.id === "urlRules") return <UrlRulesPanel t={t} rich={rich} level={level} />;
    if (row.id === "license" && licenseOpen) return <LicenseText />;
    if (row.id === "fileName")
      return <FileNameEditor settings={editing.settings} profileId={editing.id} onChange={patch => void updateProfile(patch)} expert={level === 3} />;
    return null;
  };

  const sectionDef = SECTIONS.find(s => s.id === section)!;
  const sectionTitle = (id: SectionId) => t(SECTIONS.find(s => s.id === id)!.titleKey);
  const shownRows = rowsFor(section, level);
  const hidden = hiddenChangedCount(
    section,
    level,
    (sectionDef.scope === "app" ? app : editing.settings) as Record<string, unknown>,
    (sectionDef.scope === "app" ? view.defaults.app : view.defaults.profile) as Record<string, unknown>,
    view.secrets[editing.id] ?? NO_PROFILE_SECRETS
  );
  const dangerStrip = !searching && level === 3 && shownRows.some(r => r.danger);
  const totalShown = ROWS.filter(r => r.level <= level).length;
  const flag = showFlag(level, searching);

  const heading = searching ? t("settings.window.searchResults") : t(sectionDef.titleKey);
  const subheading = searching
    ? rich("settings.window.searchCount", { values: { n: results.length } })
    : `${t(sectionDef.descKey)} ${
        sectionDef.scope === "app" ? t("settings.window.appScope") : rich("settings.window.profileScope", { values: { name: editing.name } })
      }`;

  const profileSections = sections.filter(id => SECTIONS.find(s => s.id === id)!.scope === "profile");
  const appSections = sections.filter(id => SECTIONS.find(s => s.id === id)!.scope === "app");
  const navButton = (id: SectionId) => {
    const selected = !searching && id === section;
    return (
      <button
        key={id}
        type="button"
        aria-current={selected ? "page" : undefined}
        onClick={() => useSettingsStore.setState({ section: id, query: "" })}
        className={`w-full text-left px-3 h-8 shrink-0 rounded-full text-[13px] font-medium transition-colors ${
          selected ? "bg-[var(--accent-fill)] text-white" : "text-[var(--text-menu)] hover:bg-white/5 hover:text-white"
        }`}
      >
        {t(SECTIONS.find(s => s.id === id)!.titleKey)}
      </button>
    );
  };

  return (
    <>
    <AnimatePresence>
      {open && (
        <motion.div
          key="settings"
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduceMotion ? undefined : { opacity: 0 }}
          // Same layer as the snow (z-9999) and What's new; the DOM order (snow, this window, the import
          // preview, What's new) keeps the snow under it and What's new, opened from About, above it.
          className="fixed inset-0 z-[9999] bg-black/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
        >
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
            className="w-full max-w-[1120px] h-full max-h-[760px] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] overflow-hidden focus:outline-none"
          >
            <TopBar
              t={t}
              level={level}
              levelName={levelName}
              query={query}
              profileName={editing.name}
              profiles={view.profiles}
              editingId={editing.id}
            />

            <div className="flex-1 min-h-0 flex">
              <nav aria-label={t("settings.window.sections")} className="w-[220px] shrink-0 overflow-y-auto p-3 border-r border-[var(--line-strong)] flex flex-col gap-1">
                {profileSections.map(navButton)}
                {profileSections.length > 0 && appSections.length > 0 && <div className="my-2 shrink-0 border-t border-[var(--line-strong)]" />}
                {appSections.map(navButton)}
              </nav>

              <main className="flex-1 min-w-0 overflow-y-auto px-8 py-6">
                <h2 id="settings-title" className="text-[19px] font-semibold text-white">
                  {heading}
                </h2>
                <p className="mt-1 text-[12.5px] text-[var(--text-icon)]">{subheading}</p>

                {view.secretsLost && (
                  <div className="mt-4 flex gap-2.5 items-start rounded-lg border border-[rgb(var(--err-rgb)/0.4)] bg-[rgb(var(--err-rgb)/0.1)] px-3.5 py-3 text-[13px] text-[var(--err-soft)]">
                    <span className="flex-1">{t("settings.secrets.lost")}</span>
                    <button
                      type="button"
                      aria-label={t("settings.secrets.lostDismiss")}
                      title={t("settings.secrets.lostDismiss")}
                      onClick={() => void store().dismissSecretsLost()}
                      className="shrink-0 h-6 w-6 rounded flex items-center justify-center text-[var(--err-soft)] hover:bg-white/10"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                {dangerStrip && (
                  <div className="mt-4 flex gap-2.5 items-start rounded-lg border border-[rgb(var(--warn-rgb)/0.4)] bg-[rgb(var(--warn-rgb)/0.1)] px-3.5 py-3 text-[13px] text-[var(--warn-soft)]">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" style={{ stroke: "var(--warn)" }} strokeWidth="2" aria-hidden="true" className="shrink-0 mt-px">
                      <path d="M12 3 2 20h20L12 3z" />
                      <path d="M12 10v4M12 17.5v.5" />
                    </svg>
                    <span>{t("settings.window.dangerStrip")}</span>
                  </div>
                )}

                <div className="mt-2">
                  {searching ? (
                    results.length === 0 ? (
                      <p className="py-8 text-[13px] text-[var(--text-icon)]">{t("settings.window.noMatch")}</p>
                    ) : (
                      results.map(({ row, needsLevel }) => (
                        <SettingsRow
                          key={row.id}
                          row={shownRow(row)}
                          t={t}
                          showFlag={flag}
                          where={sectionTitle(row.section)}
                          action={needsLevel ? switchLevelButton(needsLevel) : undefined}
                          below={below(row)}
                          note={noteOf(row)}
                        >
                          {control(row)}
                        </SettingsRow>
                      ))
                    )
                  ) : (
                    shownRows.map(row => (
                      <SettingsRow key={row.id} row={shownRow(row)} t={t} showFlag={flag} below={below(row)} note={noteOf(row)}>
                        {control(row)}
                      </SettingsRow>
                    ))
                  )}
                </div>

                {!searching && hidden.count > 0 && hidden.level && (
                  <div className="mt-5 flex items-center justify-between gap-4 rounded-lg border border-[var(--line-strong)] bg-[var(--bg-raised)] px-4 py-3 text-[13px] text-[var(--text-menu)]">
                    <span>{rich("settings.window.hidden", { values: { n: hidden.count } })}</span>
                    {switchLevelButton(hidden.level)}
                  </div>
                )}
              </main>
            </div>

            <footer className="flex items-center justify-between gap-4 px-5 h-11 shrink-0 border-t border-[var(--line-strong)] text-[12px] text-[var(--text-icon)]">
              <span>{t("settings.window.saved")}</span>
              <span>
                {t(`settings.level.desc.${level}`)} {rich("settings.window.count", { values: { n: totalShown } })}
              </span>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
    {/* Outside the window: Tools > Import profiles can show it while the window is opening. */}
    <ImportPreviewDialog t={t} rich={rich} />
    </>
  );
}

function TopBar({
  t,
  level,
  levelName,
  query,
  profileName,
  profiles,
  editingId
}: {
  t: (key: string) => string;
  level: Level;
  levelName: (l: Level) => string;
  query: string;
  profileName: string;
  profiles: { id: string; name: string }[];
  editingId: string;
}) {
  const [listOpen, setListOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEscapeToClose(listOpen, () => {
    setListOpen(false);
    toggleRef.current?.focus();
  });
  useEffect(() => {
    if (!listOpen) return;
    const onDown = (e: MouseEvent) => {
      if (listRef.current && !listRef.current.contains(e.target as Node)) setListOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [listOpen]);

  return (
    <div className="flex items-center gap-4 px-5 h-16 shrink-0 border-b border-[var(--line-strong)]">
      <div ref={listRef} className="relative flex items-center gap-1.5 min-w-0">
        <h1 className="m-0 text-[13.5px] font-semibold text-[var(--text-icon)] shrink-0">{t("settings.window.editing")}</h1>
        <span className="text-[var(--text-icon)]">▸</span>
        <button
          ref={toggleRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={listOpen}
          onClick={() => setListOpen(o => !o)}
          className="flex items-center gap-1 min-w-0 text-[15px] font-bold text-white hover:text-[var(--accent-text)]"
        >
          <span className="truncate max-w-[220px]">{profileName}</span>
          <ChevronDown size={15} className="shrink-0" />
        </button>
        {listOpen && (
          <ul
            role="listbox"
            aria-label={t("settings.window.profileList")}
            className="absolute left-0 top-full mt-2 z-10 w-64 max-h-72 overflow-y-auto py-1 bg-[var(--bg-raised)] border border-[var(--line-strong)] rounded-lg shadow-[0_18px_32px_rgba(0,0,0,0.45)]"
          >
            {profiles.map(p => (
              <li key={p.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={p.id === editingId}
                  onClick={() => {
                    useSettingsStore.setState({ editingProfileId: p.id });
                    setListOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 text-[13px] truncate hover:bg-white/5 ${
                    p.id === editingId ? "text-[var(--accent-text)] font-semibold" : "text-gray-200"
                  }`}
                >
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <label className="flex-1 flex items-center gap-2 h-9 px-3 rounded-md bg-[var(--bg-raised)] border border-[var(--line-strong)] focus-within:border-[var(--accent)] min-w-[160px]">
        <Search size={15} className="text-[var(--text-icon)] shrink-0" />
        <input
          type="search"
          aria-label={t("settings.window.search")}
          placeholder={t("settings.window.search")}
          value={query}
          onChange={e => useSettingsStore.setState({ query: e.target.value })}
          className="flex-1 min-w-0 bg-transparent text-[13px] text-white placeholder:text-[var(--text-muted)] focus:outline-none"
        />
      </label>

      <div role="radiogroup" aria-label={t("settings.window.level")} className="flex shrink-0 p-1 rounded-full bg-[var(--bg-raised)]">
        {LEVELS.map(l => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={l === level}
            onClick={() => {
              if (l !== level) void useSettingsStore.getState().updateApp({ settingsLevel: settingsLevelOf(l) });
            }}
            className={`h-7 px-3.5 rounded-full text-[12.5px] font-semibold transition-colors ${
              l === level ? "bg-[var(--accent-fill)] text-white" : "text-[var(--text-menu)] hover:text-white"
            }`}
          >
            {levelName(l)}
          </button>
        ))}
      </div>

      <button
        type="button"
        aria-label={t("settings.window.close")}
        onClick={() => useSettingsStore.getState().close()}
        className="shrink-0 p-2 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
      >
        <X size={18} />
      </button>
    </div>
  );
}
