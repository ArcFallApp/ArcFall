import { useEffect, useState } from "react";
import { Wifi } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { followedKeyCached, useFollow } from "../../features/follow/followStore";
import { channelUrl } from "../../features/follow/channelUrl";

interface Props {
  url: string;
  /** Shows the wifi page (the follow page). */
  onOpenFollow: () => void;
}

/** In the address bar, on a channel link: "Follow channel", or a faint "✓ Following" that opens the channel's page. */
export function FollowPill({ url, onOpenFollow }: Props) {
  const { t } = useI18n();
  const state = useFollow(s => s.state);
  const isChannel = channelUrl(url);
  const link = url.trim();
  /** The last answer and the link it is for. Another link: nothing is drawn rather than the wrong
   *  pill; the same link asked again after a follow change keeps its pill until the new answer. */
  const [answer, setAnswer] = useState<{ link: string; key: string | null } | null>(null);
  const followed = answer?.link === link ? answer.key !== null : null;

  useEffect(() => {
    if (!isChannel) return;
    let stale = false;
    void followedKeyCached(link).then(key => !stale && setAnswer({ link, key }));
    return () => {
      stale = true;
    };
  }, [isChannel, link, state]);

  if (!isChannel || followed === null) return null;

  if (followed) {
    return (
      <button
        type="button"
        onClick={() => {
          useFollow.getState().setOpenKey(answer?.key ?? null);
          onOpenFollow();
        }}
        className="shrink-0 h-7 px-2.5 rounded-full flex items-center gap-1 text-[12px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-strong)]"
      >
        {t("follow.following")}
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={t("follow.followChannel")}
      onClick={() => useFollow.getState().openAdd(link)}
      className="shrink-0 h-7 px-2.5 rounded-full flex items-center gap-1.5 text-[12px] font-semibold border border-[var(--accent)] text-[var(--accent)] hover:bg-[rgb(var(--accent-rgb)/0.1)]"
    >
      <Wifi size={12} className="shrink-0" />
      <span className="max-[700px]:hidden">{t("follow.followChannel")}</span>
    </button>
  );
}

/** The dot on the wifi button: a channel has new videos or videos waiting for an answer. */
export function FollowDot() {
  const hasNews = useFollow(s => s.hasNews);
  if (!hasNews) return null;
  return <span data-follow-dot aria-hidden className="absolute top-1 right-1 z-20 h-2 w-2 rounded-full bg-[var(--accent)] pointer-events-none" />;
}
