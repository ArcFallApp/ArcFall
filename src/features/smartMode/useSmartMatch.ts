import { useCallback, useEffect, useState } from "react";
import { ipc } from "../../lib/ipc";
import type { UrlRuleMatch } from "../../lib/ipc/types";
import { useSettingsStore } from "../settings/useSettingsStore";

const DEBOUNCE_MS = 150;

/**
 * The Smart Mode rule the link in the URL bar would use (Rust matches; the download asks again
 * when it starts). `skipped`: the user turned the rule off for this link by clicking the chip; a
 * new link brings it back.
 */
export function useSmartMatch(url: string): { match: UrlRuleMatch | null; skipped: boolean; toggleSkip(): void } {
  const smartMode = useSettingsStore(s => s.view?.app.smartMode ?? false);
  // A changed rule or profile (renamed, deleted) can change the answer for the same link.
  const rules = useSettingsStore(s => s.view?.urlRules);
  const profiles = useSettingsStore(s => s.view?.profiles);
  // Kept with the link it answers: the CC/quality shortcuts change the shown profile for good, so
  // a new link must not act on the previous link's rule while its own answer is on the way.
  const [answer, setAnswer] = useState<{ url: string; found: UrlRuleMatch | null }>({ url, found: null });
  const [skipped, setSkipped] = useState(false);
  const [skippedUrl, setSkippedUrl] = useState(url);

  // Reset during render (not in an effect) so the new link never shows the old link's skip.
  if (skippedUrl !== url) {
    setSkippedUrl(url);
    setSkipped(false);
  }

  useEffect(() => {
    if (!smartMode || !url.trim()) {
      setAnswer({ url, found: null });
      return;
    }
    // An answer for an older link (or older rules) arrives after this cleanup and is dropped.
    let current = true;
    const timer = setTimeout(() => {
      ipc
        .matchUrlRule({ url, ignoreSwitch: false })
        .then(found => {
          if (current) setAnswer({ url, found });
        })
        .catch(() => {
          if (current) setAnswer({ url, found: null });
        });
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [url, smartMode, rules, profiles]);

  const toggleSkip = useCallback(() => setSkipped(s => !s), []);
  const match = smartMode && answer.url === url ? answer.found : null;
  return { match, skipped, toggleSkip };
}
