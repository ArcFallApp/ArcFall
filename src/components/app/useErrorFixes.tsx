import { useRef, useState } from "react";
import type { DownloadItem } from "../../types";
import type { DownloadMenuHandlers } from "../../lib/downloadMenu/getDownloadMenuActions";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useDependencyStore } from "../../features/dependencies/useDependencyStore";
import { CookieBrowserMenu, type ChosenCookieBrowser } from "./CookieBrowserMenu";

export interface ErrorFixProps {
  onRetryWithCookies?: (item: DownloadItem, browser?: ChosenCookieBrowser) => void;
  onPickFormat?: (item: DownloadItem) => void;
  onUpdateAndRetry?: (item: DownloadItem) => Promise<void> | void;
}

/** A failed card's fixes as menu handlers (list and terminal), and the browser picker that
 * "Retry with cookies" opens at the menu button when the card's profile has no browser yet. */
export function useErrorFixes({ onRetryWithCookies, onPickFormat, onUpdateAndRetry }: ErrorFixProps) {
  const profiles = useSettingsStore(s => s.view?.profiles);
  const updatingYtdlp = useDependencyStore(s => s.installing);
  const [picking, setPicking] = useState<DownloadItem | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);

  const handlersFor = (anchor: () => HTMLElement | null): DownloadMenuHandlers => ({
    onRetryWithCookies:
      onRetryWithCookies &&
      (item => {
        const profile = profiles?.find(p => p.id === item.profileId);
        if (profile && profile.settings.cookiesBrowser !== "none") return onRetryWithCookies(item);
        anchorRef.current = anchor();
        if (anchorRef.current) setPicking(item);
      }),
    onPickFormat,
    onUpdateAndRetry: onUpdateAndRetry && (item => void onUpdateAndRetry(item)),
    onInstallComponent: () => useDependencyStore.getState().openDialog(),
    updatingYtdlp
  });

  const picker = (
    <CookieBrowserMenu
      open={!!picking}
      anchorRef={anchorRef as React.RefObject<HTMLElement>}
      onClose={() => setPicking(null)}
      onPick={browser => picking && onRetryWithCookies?.(picking, browser)}
      placement="top-center"
    />
  );

  return { handlersFor, picker };
}
