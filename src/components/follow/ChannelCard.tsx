import { AlertTriangle } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { isSafeThumbUrl } from "../../utils/url";
import type { FollowChannel } from "../../features/follow/types";

/** Whole days until a pause ends (a part day counts as a day); null = until resumed. */
export function pauseDaysLeft(channel: FollowChannel, nowSec = Date.now() / 1000): number | null {
  const until = channel.paused?.until;
  if (until == null) return null;
  return Math.max(1, Math.ceil((until - nowSec) / 86400));
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map(w => w[0]).join("").toLocaleUpperCase("tr") || "?";
}

export function ChannelAvatar({ name, avatar, size = 44 }: { name: string; avatar: string | null; size?: number }) {
  return isSafeThumbUrl(avatar) ? (
    <img src={avatar ?? undefined} alt="" className="rounded-full object-cover shrink-0" style={{ width: size, height: size }} />
  ) : (
    <div
      aria-hidden
      className="rounded-full shrink-0 flex items-center justify-center bg-[rgb(var(--accent-rgb)/0.25)] text-white font-semibold text-sm"
      style={{ width: size, height: size }}
    >
      {initials(name)}
    </div>
  );
}

export type ChannelStatus = { text: string; tone: "accent" | "warn" | "muted"; /** yt-dlp's own words, on hover. */ detail?: string };

/** How a channel stands, in one line: paused, its last error, its new videos, or nothing new. */
export function channelStatus(channel: FollowChannel, t: (key: string) => string): ChannelStatus {
  if (channel.paused !== null) {
    const days = pauseDaysLeft(channel);
    return { text: days === null ? t("follow.paused") : t("follow.pausedLeft").replace("{count}", String(days)), tone: "muted" };
  }
  if (channel.lastError) {
    const known = channel.lastError === "blocked" || channel.lastError === "profileMissing";
    return known
      ? { text: t(`follow.error.${channel.lastError}`), tone: "warn" }
      : { text: t("follow.checkFailed"), tone: "warn", detail: channel.lastError };
  }
  if (channel.unseenBadge > 0) return { text: t("follow.newCount").replace("{count}", String(channel.unseenBadge)), tone: "accent" };
  return { text: channel.lastCheck === null ? t("follow.notChecked") : t("follow.noNew"), tone: "muted" };
}

export function StatusLine({ status }: { status: ChannelStatus }) {
  return (
    <div
      className={`text-[13px] truncate flex items-center gap-1 ${
        status.tone === "accent" ? "text-[var(--accent)]" : status.tone === "warn" ? "text-warn" : "text-gray-400"
      }`}
    >
      {status.tone === "warn" && <AlertTriangle size={13} className="shrink-0" />}
      {status.tone === "accent" && <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />}
      <span className="truncate">{status.text}</span>
    </div>
  );
}

interface Props {
  channel: FollowChannel;
  profileName: string;
  onOpen?: () => void;
  onDecide: (download: boolean) => void;
}

/** One followed channel on the wifi page: name, how it stands, its latest video, its profile. */
export function ChannelCard({ channel, profileName, onOpen, onDecide }: Props) {
  const { t } = useI18n();
  const pending = channel.videos.filter(v => v.state === "pendingDecision").length;
  const latest = channel.videos[0] ?? null;
  const paused = channel.paused !== null;

  const status = channelStatus(channel, t);

  return (
    <div
      data-testid="follow-card"
      className={`relative rounded-xl border border-[var(--line)] bg-[var(--bg-card)] p-4 flex flex-col gap-3 min-w-0 ${paused ? "opacity-60" : ""}`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex items-center gap-3 text-left min-w-0 "
        title={status.detail}
      >
        <ChannelAvatar name={channel.name} avatar={channel.avatar} />
        <div className="min-w-0">
          <h3 className="text-white font-semibold truncate">{channel.name}</h3>
          <StatusLine status={status} />
        </div>
      </button>

      <div className="flex items-center gap-3 min-w-0">
        {latest && isSafeThumbUrl(latest.thumb) ? (
          <img src={latest.thumb ?? undefined} alt="" className="w-[72px] h-[40px] rounded-md object-cover shrink-0" />
        ) : (
          <div aria-hidden className="w-[72px] h-[40px] rounded-md bg-white/5 shrink-0" />
        )}
        <div className="min-w-0">
          <div className="text-[12px] text-gray-500">{t("follow.lastVideo")}</div>
          <div className="text-[13px] text-gray-200 truncate">{latest?.title ?? "—"}</div>
        </div>
      </div>

      {pending > 0 && (
        <div className="flex items-center gap-2 text-[13px] rounded-lg bg-white/5 px-3 py-2">
          <span className="flex-1 text-gray-200 truncate">{t("follow.waiting").replace("{count}", String(pending))}</span>
          <button type="button" onClick={() => onDecide(true)} className="px-2 py-0.5 rounded-md bg-[var(--accent-fill)] text-white hover:brightness-110">
            {t("follow.download")}
          </button>
          <button type="button" onClick={() => onDecide(false)} className="px-2 py-0.5 rounded-md border border-white/10 text-gray-200 hover:border-white/30">
            {t("follow.skip")}
          </button>
        </div>
      )}

      <div>
        <span className="inline-block rounded-full border border-white/10 px-2.5 py-0.5 text-[12px] text-gray-300 max-w-full truncate">{profileName}</span>
      </div>
    </div>
  );
}
