// "Ask for format": the window that lists a link's formats and starts the download with the one
// chosen. One window at a time; the host shows the head of the ask queue (useAskFormat).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertTriangle, Info, ListChecks, Loader2, X } from "lucide-react";
import { downloadErrorText } from "../../lib/downloadErrorMessage";
import { useI18n } from "../../hooks/useI18n";
import { useFocusTrap } from "../../hooks/useSettingsLayer";
import { useAskFormat, type AskRequest } from "../../features/askFormat/useAskFormat";
import { useFormatsAnswer } from "../../features/askFormat/useFormatsAnswer";
import { SectionsPickerModal } from "./SectionsPickerModal";
import {
  bothCodecs,
  choiceLabel,
  codecName,
  convertTarget,
  formatIdOf,
  profilePick,
  resultContainer,
  selectRow,
  skippedSettings,
  sortBest,
  tabOf,
  totalSize,
  type Selection,
  type Tab
} from "../../features/askFormat/formatChoice";
import type { FormatChoice, FormatEntry, Profile, SectionsChoice, VideoAnswer } from "../../lib/ipc/types";

const TABS: Tab[] = ["both", "video", "audio"];

/** 63.5 MB / 1.25 GB / 850 KB (decimal units, as yt-dlp's sizes are bytes). */
export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const rowSize = (f: FormatEntry) =>
  f.filesize !== null ? sizeText(f.filesize) : f.filesizeApprox !== null ? `~${sizeText(f.filesizeApprox)}` : "";

const isDrc = (f: FormatEntry) => /DRC/.test(f.formatNote ?? "") || /-drc$/i.test(f.id);

/** The cells of a row, left to right; empty cells are dropped. */
function rowCells(f: FormatEntry): { main: string; detail: string[] } {
  const tab = tabOf(f);
  if (tab === "audio") {
    const rate = f.abr ?? f.tbr;
    return {
      main: rate ? `${Math.round(rate)}k` : (f.formatNote ?? f.ext),
      detail: [f.ext, codecName(f.acodec), f.language ?? ""].filter(Boolean)
    };
  }
  const codecs = tab === "both" ? bothCodecs(f) : codecName(f.vcodec);
  return {
    main: f.height ? `${f.height}p` : (f.formatNote ?? f.ext),
    detail: [f.fps ? `${Math.round(f.fps)} fps` : "", f.ext, codecs, f.tbr ? `${Math.round(f.tbr)}k` : ""].filter(Boolean)
  };
}

/** Rust already drops storyboards and rows with no stream; kept out here too, whatever arrives. */
const listable = (f: FormatEntry) => f.ext !== "mhtml" && !(f.vcodec === "none" && f.acodec === "none");

const selectedIds = (sel: Selection) => [sel.combined, sel.video, sel.audio].filter((id): id is string => id !== undefined);

type ModalProps = {
  request: AskRequest;
  profile: Profile;
  onPick: (req: AskRequest, choice: FormatChoice) => void;
  /** `playlist`: the link is a list (no format is asked for lists). */
  onWithProfile: (req: AskRequest, playlist: boolean) => void;
  onCancel: () => void;
  /** A prompt above the window (dependencies, clipboard) is open: it keeps Escape and Tab. */
  layerAbove: boolean;
};

export function FormatPickerModal({ request, profile, onPick, onWithProfile, onCancel, layerAbove }: ModalProps) {
  const { t } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const layerAboveRef = useRef(layerAbove);
  layerAboveRef.current = layerAbove;
  useFocusTrap(panel, true, () => layerAboveRef.current);

  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const withProfileRef = useRef(onWithProfile);
  withProfileRef.current = onWithProfile;
  // A playlist or channel: lists are never asked, the whole list downloads with the profile.
  const { phase, retry } = useFormatsAnswer(request, profile.id, () => withProfileRef.current(request, true));

  // Escape cancels; taken in the capture phase so a window below (Settings) keeps its own state
  // (its popups yield to this window: layerAboveSettingsOpen). A prompt above keeps the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || layerAboveRef.current) return;
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const { cookiesFromBrowser, cookiesBrowser } = profile.settings;
  const errorText = (raw: string) =>
    downloadErrorText(raw, { cookiesBrowser: cookiesFromBrowser && cookiesBrowser !== "none" ? cookiesBrowser : undefined }, t) ?? raw;

  const secondaryButton =
    "min-h-[36px] px-4 rounded-md border border-[var(--line-strong)] bg-transparent text-[13px] text-gray-200 hover:bg-white/5";
  const cancelButton = (
    <button type="button" onClick={onCancel} className={secondaryButton}>
      {t("askFormat.cancel")}
    </button>
  );
  const withProfileButton = (
    <button type="button" onClick={() => onWithProfile(request, false)} className={secondaryButton}>
      {t("askFormat.withProfile")}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-[9999] bg-black/60 flex items-center justify-center px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="format-picker-title"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="w-full max-w-[720px] max-h-[85vh] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] overflow-hidden outline-none"
      >
        <div className="relative flex items-start gap-3 px-5 pt-5 pb-3">
          <ListChecks size={20} className="mt-0.5 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0 flex-1 pr-8">
            <h2 id="format-picker-title" className="text-[17px] font-bold text-white">
              {t("askFormat.title")}
            </h2>
            {phase.kind === "list" && phase.answer.title && (
              <div className="mt-0.5 text-[13px] text-gray-300 break-words">
                {phase.answer.title}
                {phase.answer.uploader && <span className="text-gray-500"> · {phase.answer.uploader}</span>}
              </div>
            )}
            {phase.kind !== "list" && <div className="mt-0.5 text-[12px] text-gray-500 break-all">{request.url}</div>}
          </div>
          <button
            type="button"
            aria-label={t("askFormat.close")}
            title={t("askFormat.close")}
            onClick={onCancel}
            className="absolute top-3 right-3 p-2 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
          >
            <X size={18} />
          </button>
        </div>

        {phase.kind === "loading" && (
          <>
            <div className="flex items-center gap-3 px-5 py-10 justify-center text-[14px] text-gray-300">
              <Loader2 size={18} className="animate-spin text-[var(--accent)]" />
              {t("askFormat.loading")}
            </div>
            <div className="flex justify-end gap-3 px-5 py-4 border-t border-[var(--line)]">{cancelButton}</div>
          </>
        )}

        {phase.kind === "error" && (
          <>
            <div className="flex items-start gap-3 px-5 py-6 text-[14px] text-[var(--err-muted)]" title={phase.raw}>
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <span className="break-words">{errorText(phase.raw)}</span>
            </div>
            <div className="flex justify-end gap-3 px-5 py-4 border-t border-[var(--line)]">
              {cancelButton}
              {withProfileButton}
              <button
                type="button"
                onClick={retry}
                className="min-h-[36px] px-4 rounded-md bg-[var(--accent-fill)] text-white text-[13px] font-semibold hover:brightness-110"
              >
                {t("askFormat.retry")}
              </button>
            </div>
          </>
        )}

        {phase.kind === "list" && !phase.answer.formats.some(listable) && (
          <>
            <div className="px-5 py-8 text-center text-[14px] text-gray-300">{t("askFormat.none")}</div>
            <div className="flex justify-end gap-3 px-5 py-4 border-t border-[var(--line)]">
              {cancelButton}
              {withProfileButton}
            </div>
          </>
        )}

        {phase.kind === "list" && phase.answer.formats.some(listable) && (
          <FormatList
            answer={phase.answer}
            profile={profile}
            inList={/[?&]list=/.test(request.url)}
            cancelButton={cancelButton}
            onDownload={choice => onPick(request, choice)}
          />
        )}
      </div>
    </div>
  );
}

function FormatList({
  answer,
  profile,
  inList,
  cancelButton,
  onDownload
}: {
  answer: VideoAnswer;
  profile: Profile;
  inList: boolean;
  cancelButton: React.ReactNode;
  onDownload: (choice: FormatChoice) => void;
}) {
  const { t } = useI18n();
  const rows = useMemo(() => answer.formats.filter(listable), [answer.formats]);
  const settings = profile.settings;
  const pick = useMemo(() => profilePick(rows, settings), [rows, settings]);
  const pickIds = useMemo(() => new Set(selectedIds(pick)), [pick]);
  const byTab = useMemo(() => {
    const out = { both: [], video: [], audio: [] } as Record<Tab, FormatEntry[]>;
    for (const r of rows) out[tabOf(r)].push(r);
    for (const tab of TABS) out[tab] = sortBest(out[tab]);
    return out;
  }, [rows]);

  const [sel, setSel] = useState<Selection>(pick);
  const [tab, setTab] = useState<Tab>(() =>
    pick.combined ? "both" : pick.video ? "video" : pick.audio ? "audio" : (TABS.find(x => byTab[x].length > 0) ?? "both")
  );
  const [active, setActive] = useState(0);
  const [convertChoice, setConvertChoice] = useState<boolean | null>(null);
  const list = useRef<HTMLDivElement>(null);

  // The list takes the keys as soon as it is shown.
  useEffect(() => list.current?.focus(), []);

  const tabRows = byTab[tab];
  const container = resultContainer(sel, rows);
  const target = convertTarget(settings, container, Boolean(sel.combined || sel.video));
  const convert = target ? (convertChoice ?? target.defaultOn) : false;
  const finalContainer = convert && target ? target.target : container;
  const skipped = skippedSettings(settings, finalContainer);
  const formatId = formatIdOf(sel, rows);
  const size = totalSize(sel, rows);
  const chosen = new Set(selectedIds(sel));

  const switchTab = (next: Tab) => {
    setTab(next);
    setActive(0);
  };
  const toggle = (row: FormatEntry) => setSel(s => selectRow(s, row, rows));

  const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = (d: number) => TABS[(TABS.indexOf(tab) + d + TABS.length) % TABS.length];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      setActive(a => Math.min(Math.max(a + d, 0), Math.max(tabRows.length - 1, 0)));
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      const row = tabRows[active];
      if (row) toggle(row);
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft" || (e.key === "Tab" && e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      switchTab(step(e.key === "ArrowLeft" || e.shiftKey ? -1 : 1));
    }
  };

  const download = () => {
    if (!formatId) return;
    onDownload({
      formatId,
      convert,
      container,
      label: choiceLabel(sel, rows),
      audioOnly: !(sel.combined || sel.video),
      title: answer.title,
      uploader: answer.uploader,
      thumb: answer.thumb
    });
  };

  const skippedText = skipped
    .map(s => (s.detail ? `${t(`askFormat.skip.${s.key}`)} (${s.detail})` : t(`askFormat.skip.${s.key}`)))
    .join(", ");

  return (
    <>
      <div role="tablist" className="flex gap-1 px-5 border-b border-[var(--line)]">
        {TABS.map(x => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            onClick={() => switchTab(x)}
            className={`px-3 py-2 text-[13px] border-b-2 -mb-px ${
              tab === x ? "border-[var(--accent)] text-white font-semibold" : "border-transparent text-gray-400 hover:text-gray-200"
            }`}
          >
            {t(`askFormat.tab.${x}`)} <span className="text-gray-500 font-normal">{byTab[x].length}</span>
          </button>
        ))}
      </div>

      <div
        ref={list}
        role="listbox"
        tabIndex={0}
        aria-multiselectable="true"
        aria-activedescendant={tabRows[active] ? `fmt-${tabRows[active].id}` : undefined}
        onKeyDown={onListKey}
        className="flex-1 min-h-[160px] overflow-y-auto px-3 py-2 outline-none focus-visible:ring-1 focus-visible:ring-[rgb(var(--accent-rgb)/0.4)]"
      >
        {tabRows.length === 0 && <div className="py-8 text-center text-[13px] text-gray-500">{t("askFormat.tab.empty")}</div>}
        {tabRows.map((f, i) => {
          const { main, detail } = rowCells(f);
          const isChosen = chosen.has(f.id);
          const full = [main, ...detail, isDrc(f) ? "DRC" : "", rowSize(f), f.id].filter(Boolean).join(" · ");
          return (
            <div
              key={f.id}
              id={`fmt-${f.id}`}
              role="option"
              aria-selected={isChosen}
              data-format-id={f.id}
              title={full}
              onClick={() => {
                setActive(i);
                toggle(f);
              }}
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 rounded-md cursor-pointer text-[13px] border ${
                isChosen
                  ? "border-[var(--accent)] bg-[rgb(var(--accent-rgb)/0.1)] text-white"
                  : "border-transparent text-gray-300 hover:bg-white/[0.04]"
              } ${i === active ? "ring-1 ring-white/15" : ""}`}
            >
              <span className="w-14 font-semibold text-white">{main}</span>
              {detail.map((d, k) => (
                <span key={k} className="text-gray-300">
                  {d}
                </span>
              ))}
              {isDrc(f) && (
                <span className="px-1.5 rounded bg-white/10 text-[11px] text-gray-200" title="Dynamic Range Compression">
                  DRC
                </span>
              )}
              {pickIds.has(f.id) && (
                <span className="px-1.5 rounded bg-[rgb(var(--accent-rgb)/0.2)] text-[11px] text-[var(--accent-text)]">
                  {t("askFormat.profilePick")}
                </span>
              )}
              <span className="ml-auto text-gray-200">{rowSize(f)}</span>
              <span className="w-16 text-right text-[11px] text-gray-500 break-all">{f.id}</span>
            </div>
          );
        })}
      </div>

      <div className="px-5 pt-3 space-y-2 border-t border-[var(--line)] text-[12px] text-gray-400">
        {inList && (
          <div className="flex items-start gap-2">
            <Info size={14} className="mt-px shrink-0" />
            <span>{t("askFormat.inList")}</span>
          </div>
        )}
        {skipped.length > 0 && (
          <div className="flex items-start gap-2">
            <Info size={14} className="mt-px shrink-0" />
            <span>{t("askFormat.skipped").replace("{list}", () => skippedText)}</span>
          </div>
        )}
        {target && (
          <label className="flex items-center gap-2 cursor-pointer text-gray-200">
            <button
              type="button"
              role="switch"
              aria-checked={convert}
              onClick={() => setConvertChoice(!convert)}
              className={`relative w-8 h-[18px] rounded-full transition-colors ${convert ? "bg-[var(--accent)]" : "bg-[var(--bg-strong)]"}`}
            >
              <span
                className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-all ${convert ? "left-[16px]" : "left-[2px]"}`}
              />
            </button>
            <span>{t("askFormat.convert").replace("{format}", () => target.target.toUpperCase())}</span>
          </label>
        )}
      </div>

      <div className="flex items-center gap-3 px-5 py-4">
        <span data-testid="format-total" className="flex-1 text-[13px] text-gray-300">
          {formatId &&
            (size
              ? t("askFormat.total").replace("{size}", () => `${size.approx ? "~" : ""}${sizeText(size.bytes)}`)
              : t("askFormat.noSize"))}
          {sel.video && !sel.audio && !sel.combined && formatId?.includes("+") && (
            <span className="text-gray-500"> · {t("askFormat.autoAudio")}</span>
          )}
        </span>
        {cancelButton}
        <button
          type="button"
          disabled={!formatId}
          onClick={download}
          className="min-h-[36px] px-5 rounded-md bg-[var(--accent-fill)] text-white text-[13px] font-semibold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {t("askFormat.download")}
        </button>
      </div>
    </>
  );
}

type HostProps = {
  /** A prompt rendered above the window is open (see ModalProps.layerAbove). */
  layerAbove: boolean;
  profiles: Profile[];
  activeProfile: Profile | null;
  onPick: (req: AskRequest, choice: FormatChoice) => void;
  onWithProfile: (req: AskRequest, playlist: boolean) => void;
  /** The parts window's answer (null: the whole video). */
  onPartsDone: (req: AskRequest, sections: SectionsChoice | null, answer: VideoAnswer) => void;
};

/** Shows the window for the head of the ask queue (its parts step first); each request, and
 * each step of it, gets a fresh window. */
export function FormatPickerHost({ layerAbove, profiles, activeProfile, onPick, onWithProfile, onPartsDone }: HostProps) {
  const head = useAskFormat(s => s.queue[0]);
  const keys = useRef(new WeakMap<AskRequest, number>());
  const next = useRef(0);
  if (!head) return null;
  // The profile chosen when the link was sent; gone since (deleted) → the active one.
  const profile = profiles.find(p => p.id === head.profileId) ?? activeProfile;
  if (!profile) return null;
  if (!keys.current.has(head)) keys.current.set(head, ++next.current);
  const onCancel = () => useAskFormat.getState().finishCurrent(false);
  if (head.steps.parts && !head.partsDone)
    return (
      <SectionsPickerModal
        key={keys.current.get(head)}
        request={head}
        profile={profile}
        onDone={onPartsDone}
        onWithProfile={onWithProfile}
        onCancel={onCancel}
        layerAbove={layerAbove}
      />
    );
  return (
    <FormatPickerModal
      key={keys.current.get(head)}
      request={head}
      profile={profile}
      onPick={onPick}
      onWithProfile={onWithProfile}
      onCancel={onCancel}
      layerAbove={layerAbove}
    />
  );
}
