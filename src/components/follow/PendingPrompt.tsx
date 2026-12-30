import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../hooks/useI18n";
import { ipc } from "../../lib/ipc";
import { useFollow } from "../../features/follow/followStore";
import type { FollowState } from "../../features/follow/types";

const pendingKeys = (state: FollowState | null) =>
  new Set((state?.channels ?? []).filter(c => c.videos.some(v => v.state === "pendingDecision")).map(c => c.key));

/**
 * "N new videos came out while <Channel> was paused. Download them?" — asked only when the videos
 * start waiting while the window is open. Those already waiting when the app opened, or that
 * started waiting while the window was hidden, are asked on the channel's card instead.
 */
export function PendingPrompt() {
  const { t } = useI18n();
  const state = useFollow(s => s.state);
  const known = useRef<Set<string> | null>(null);
  const [asking, setAsking] = useState<string[]>([]);

  useEffect(() => {
    const now = pendingKeys(state);
    if (state !== null && known.current !== null && document.visibilityState === "visible") {
      const fresh = [...now].filter(key => !known.current!.has(key));
      if (fresh.length > 0) setAsking(list => [...list, ...fresh.filter(key => !list.includes(key))]);
    }
    if (state !== null) known.current = now;
    // A channel answered elsewhere (its card) is no longer asked here.
    setAsking(list => (list.some(key => !now.has(key)) ? list.filter(key => now.has(key)) : list));
  }, [state]);

  const key = asking[0];
  const channel = key ? state?.channels.find(c => c.key === key) : undefined;
  if (!channel) return null;
  const count = channel.videos.filter(v => v.state === "pendingDecision").length;

  const answer = (download: boolean) => {
    void ipc.follow.decide({ key: channel.key, download }).catch(() => {});
    setAsking(list => list.filter(k => k !== channel.key));
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 no-drag p-4">
      <div role="alertdialog" className="bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-md p-6 space-y-4">
        <p className="text-sm text-gray-200 leading-relaxed">
          {t("follow.pendingQuestion").replace("{name}", channel.name).replace("{count}", String(count))}
        </p>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => answer(false)} className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30">
            {t("follow.skip")}
          </button>
          <button type="button" onClick={() => answer(true)} className="px-4 py-2 rounded-lg bg-[var(--accent-fill)] text-white hover:brightness-110">
            {t("follow.download")}
          </button>
        </div>
      </div>
    </div>
  );
}
