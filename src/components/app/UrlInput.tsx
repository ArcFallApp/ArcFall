import { Clipboard, ClipboardX, Link2, Sparkles, ListChecks, ListTodo, Scissors, Captions, Cookie, Archive, Download, X } from "lucide-react";
import { useRef, useState } from "react";
import { ResolutionSelector } from "./ResolutionSelector";
import { CookieBrowserMenu, type ChosenCookieBrowser } from "./CookieBrowserMenu";
import type { CookieBrowser } from "../../lib/ipc/types";
import { IconButton } from "./shared/IconButton";
import { useI18n } from "../../hooks/useI18n";
import { UrlSnowRidge } from "../decor/winter/UrlSnowRidge";
import { FollowPill } from "../follow/FollowPill";

const URL_ACTION_ICON_SIZE = 18;

/** Smart Mode and the shown profile's shortcuts in the URL bar. */
export interface UrlSmartProps {
  smartMode: boolean;
  onToggleSmart: () => void;
  /** The profile a Smart Mode rule picked for this link; `skipped` = turned off for this link. */
  chip: { name: string; skipped: boolean; onToggle: () => void } | null;
  /** Subtitles and download archive of the profile the link will use. */
  subsOn: boolean;
  onToggleSubs: () => void;
  archiveOn: boolean;
  onToggleArchive: () => void;
  /** Browser cookies of that profile: on/off and the chosen browser ("none" = never chosen). */
  cookiesOn: boolean;
  cookiesBrowser: CookieBrowser;
  onToggleCookies: () => void;
  /** A browser picked from the list: store it and turn cookies on. */
  onPickCookieBrowser: (browser: ChosenCookieBrowser) => void;
  /** That profile's name, for the tooltips. */
  profileName: string;
  /** "Ask for format": off, for the next download only, or always. */
  askMode: "off" | "once" | "always";
  /** The ask button: `shift` = Shift+click (or Shift+Enter/Space), which toggles "always". */
  onAskPress: (shift: boolean) => void;
  /** "Choose parts": same three modes and presses as the ask button. */
  partsMode: "off" | "once" | "always";
  onPartsPress: (shift: boolean) => void;
}

interface Props extends UrlSmartProps {
  url: string;
  clipboardEnabled: boolean;
  onToggleClipboard: () => void;
  onUrlChange: (value: string) => void;
  onSubmit: () => void;
  onRedo: () => void;
  onClear: () => void;
  /** Shows the follow page (the address bar's "✓ Following" pill). */
  onOpenFollow: () => void;
  resolutionSelectorProps?: React.ComponentProps<typeof ResolutionSelector>;
}

export function UrlInput({
  url,
  clipboardEnabled,
  onToggleClipboard,
  onUrlChange,
  onSubmit,
  onRedo,
  onClear,
  onOpenFollow,
  resolutionSelectorProps,
  smartMode,
  onToggleSmart,
  chip,
  subsOn,
  onToggleSubs,
  archiveOn,
  onToggleArchive,
  cookiesOn,
  cookiesBrowser,
  onToggleCookies,
  onPickCookieBrowser,
  profileName,
  askMode,
  onAskPress,
  partsMode,
  onPartsPress
}: Props) {
  const cookieRef = useRef<HTMLButtonElement>(null);
  const [cookieMenuOpen, setCookieMenuOpen] = useState(false);
  // The bar and its field, for the winter snow on the bar's top edge.
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  const [inputEl, setInputEl] = useState<HTMLInputElement | null>(null);
  const { t, rich } = useI18n();
  const onOff = (on: boolean) => t(on ? "common.on" : "common.off");
  const chipName = chip ? rich("url.chip.using", { values: { name: chip.name } }) : "";
  // "With {name}" split around the name, so a skipped chip strikes through only the name.
  const [chipBefore = "", chipAfter = ""] = t("url.chip.using").split("{name}");
  const chipNameClass = chip?.skipped ? "line-through" : "";
  const cookieState = cookiesOn
    ? `${onOff(true)} — ${t(`settings.option.browser.${cookiesBrowser}`)}`
    : onOff(false);
  return (
    <div className="relative w-full flex justify-center">
      <UrlSnowRidge bar={barEl} input={inputEl} />
      <div ref={setBarEl} className="w-full max-w-5xl border border-[var(--line)] rounded-lg bg-[var(--bg-field)] h-14 pl-1.5 pr-3 flex items-center gap-2 shadow-[0_18px_40px_rgba(0,0,0,0.35)]">
        <button
          onClick={onToggleClipboard}
          className={`h-11 w-11 rounded-md flex items-center justify-center transition ${clipboardEnabled ? "bg-[rgb(var(--accent-rgb)/0.12)] text-[var(--accent)]" : "bg-transparent text-[var(--text-faint)]"
            }`}
          aria-label={clipboardEnabled ? t("url.clipboard.on") : t("url.clipboard.off")}
          title={clipboardEnabled ? t("url.clipboard.on") : t("url.clipboard.off")}
        >
          {clipboardEnabled ? <Clipboard size={20} /> : <ClipboardX size={20} />}
        </button>
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <input
            ref={setInputEl}
            className="flex-1 min-w-0 bg-transparent outline-none text-[var(--text-strong)] placeholder:text-[var(--text-muted)] text-[15px] font-semibold"
            placeholder={t("url.placeholder")}
            value={url}
            onChange={e => onUrlChange(e.target.value)}
            onKeyDown={e => e.key === "Enter" && onSubmit()}
          />
          {chip && (
            <button
              type="button"
              onClick={chip.onToggle}
              aria-pressed={!chip.skipped}
              aria-label={chip.skipped ? `${chipName}. ${t("url.chip.skipped")}` : chipName}
              title={chip.skipped ? t("url.chip.skipped") : chipName}
              className={`shrink-0 max-w-[40%] h-7 px-2.5 rounded-full flex items-center gap-1 text-[12px] font-semibold transition ${
                chip.skipped
                  ? "bg-transparent text-[var(--text-muted)]"
                  : "bg-[rgb(var(--accent-rgb)/0.12)] text-[var(--accent)]"
              }`}
            >
              <Sparkles size={12} className="shrink-0" />
              {/* Narrow windows show only the name. */}
              <span className="truncate max-[700px]:hidden">
                {chipBefore}
                <span className={chipNameClass}>{chip.name}</span>
                {chipAfter}
              </span>
              <span className={`truncate hidden max-[700px]:inline ${chipNameClass}`}>{chip.name}</span>
            </button>
          )}
          <FollowPill url={url} onOpenFollow={onOpenFollow} />
          {url !== "" && (
            <button
              type="button"
              onClick={onClear}
              aria-label={t("url.action.clear")}
              title={t("url.action.clear")}
              className="shrink-0 h-7 w-7 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-menu)] transition"
            >
              <X size={16} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-0 mr-0 text-gray-300 pr-1">
          <IconButton icon={<Link2 size={URL_ACTION_ICON_SIZE} />} label={t("url.action.paste")} onClick={onRedo} />
          <IconButton
            icon={<Sparkles size={URL_ACTION_ICON_SIZE} />}
            label={t(smartMode ? "url.action.smart.on" : "url.action.smart.off")}
            onClick={onToggleSmart}
            active={smartMode}
          />
          <button
            type="button"
            data-mode={askMode}
            aria-label={t("url.action.askFormat")}
            aria-pressed={askMode !== "off"}
            title={t(`url.action.askFormat.${askMode}`)}
            onClick={e => onAskPress(e.shiftKey)}
            onKeyDown={e => {
              // Shift+Enter/Space: the keyboard's Shift+click (a plain key stays a click).
              if (e.shiftKey && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onAskPress(true);
              }
            }}
            className={`h-8 w-8 rounded-md flex items-center justify-center transition ${
              askMode === "always" ? "text-[var(--warn)]" : askMode === "once" ? "text-[var(--accent)]" : "text-[var(--text-menu)]"
            }`}
          >
            {askMode === "always" ? <ListTodo size={URL_ACTION_ICON_SIZE} /> : <ListChecks size={URL_ACTION_ICON_SIZE} />}
          </button>
          <button
            type="button"
            data-mode={partsMode}
            aria-label={t("url.action.pickParts")}
            aria-pressed={partsMode !== "off"}
            title={t(`url.action.pickParts.${partsMode}`)}
            onClick={e => onPartsPress(e.shiftKey)}
            onKeyDown={e => {
              if (e.shiftKey && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onPartsPress(true);
              }
            }}
            className={`h-8 w-8 rounded-md flex items-center justify-center transition ${
              partsMode === "always" ? "text-[var(--warn)]" : partsMode === "once" ? "text-[var(--accent)]" : "text-[var(--text-menu)]"
            }`}
          >
            <Scissors size={URL_ACTION_ICON_SIZE} />
          </button>
          <IconButton
            icon={<Captions size={URL_ACTION_ICON_SIZE} />}
            label={rich("url.action.subs", { values: { profile: profileName, state: onOff(subsOn) } })}
            onClick={onToggleSubs}
            active={subsOn}
          />
          <IconButton
            icon={<Cookie size={URL_ACTION_ICON_SIZE} />}
            label={rich("url.action.cookie", { values: { profile: profileName, state: cookieState } })}
            // No browser yet: the first click asks which one. Right click always asks (to change it).
            // A click while the list is open only closes it.
            onClick={() =>
              cookieMenuOpen
                ? setCookieMenuOpen(false)
                : cookiesBrowser === "none"
                  ? setCookieMenuOpen(true)
                  : onToggleCookies()
            }
            onContextMenu={e => {
              e.preventDefault();
              setCookieMenuOpen(true);
            }}
            active={cookiesOn}
            pressed={cookiesOn}
            // With a browser a click toggles: only an open list (right click) is announced as one.
            menu={cookiesBrowser === "none" || cookieMenuOpen ? { expanded: cookieMenuOpen } : undefined}
            hint={cookiesBrowser === "none" ? undefined : t("url.action.cookieChange")}
            buttonRef={cookieRef}
          />
          <CookieBrowserMenu
            open={cookieMenuOpen}
            anchorRef={cookieRef}
            onClose={() => setCookieMenuOpen(false)}
            onPick={onPickCookieBrowser}
            current={cookiesBrowser}
          />
          <IconButton
            icon={<Archive size={URL_ACTION_ICON_SIZE} />}
            label={rich("url.action.archive", { values: { profile: profileName, state: onOff(archiveOn) } })}
            onClick={onToggleArchive}
            active={archiveOn}
          />
        </div>

        {resolutionSelectorProps && (
          <>
            <ResolutionSelector {...resolutionSelectorProps} />
            <div className="h-full w-px bg-[var(--line-strong)]" />
          </>
        )}
        {/* pl-1 + the bar's gap-2 = pr-3: the icon sits centred between the divider and the edge. */}
        <div className="pl-1 flex items-center justify-center">
          <button
            onClick={onSubmit}
            className="h-12 w-12 rounded-md flex justify-center items-center text-[var(--accent)] hover:text-[var(--accent-bright)] transition-colors"
            aria-label={t("url.download")}
          >
            <Download size={26} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );
}
