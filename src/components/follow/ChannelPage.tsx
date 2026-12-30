import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, MoreHorizontal, Pause, Play, Plus } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { ipc } from "../../lib/ipc";
import { sortChannels, useFollow } from "../../features/follow/followStore";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useDownloads } from "../../store/useDownloads";
import type { ChannelPatch, FollowChannel, VideoRow } from "../../features/follow/types";
import { DropdownMenu } from "../ui/DropdownMenu";
import { ChannelAvatar, StatusLine, channelStatus } from "./ChannelCard";
import { PauseMenu } from "./PauseMenu";
import { isSafeThumbUrl } from "../../utils/url";
import { followErrorMessage } from "../../features/follow/followErrorMessage";

interface Props {
  selectedKey: string;
  onSelect: (key: string) => void;
  /** Back to the card grid. */
  onBack: () => void;
}

const KNOWN_ERRORS = ["blocked", "profileMissing", "interrupted"];

/** The work place: the channels on the left, the chosen channel's videos, profile, pause and ⋯ on the right. */
export function ChannelPage({ selectedKey, onSelect, onBack }: Props) {
  const { t } = useI18n();
  const state = useFollow(s => s.state);
  const openAdd = useFollow(s => s.openAdd);
  const channels = sortChannels(state?.channels ?? []);
  const channel = channels.find(c => c.key === selectedKey);

  return (
    <div className="w-full max-w-[1040px] mx-auto px-6 py-6 flex flex-col gap-4">
      <h2 className="text-lg font-semibold text-white">{t("follow.title")}</h2>
      <div className="flex flex-col md:flex-row gap-4 items-start">
        <div className="w-full md:w-[280px] shrink-0 rounded-xl border border-[var(--line)] bg-[var(--bg-card)] p-2 flex flex-col gap-1">
          <div className="flex items-center gap-2 p-1.5">
            <button
              type="button"
              aria-label={t("follow.allChannels")}
              title={t("follow.allChannels")}
              onClick={onBack}
              className="rounded-md p-1.5 text-gray-300 hover:bg-white/5 hover:text-white"
            >
              <ArrowLeft size={16} />
            </button>
            <button
              type="button"
              onClick={() => openAdd()}
              className="flex items-center gap-1 rounded-lg bg-[var(--accent-fill)] px-3 py-1.5 text-[13px] text-white hover:brightness-110"
            >
              <Plus size={14} />
              {t("follow.addTitle")}
            </button>
            <span className="text-[12px] text-gray-500">{t("follow.channels").replace("{count}", String(channels.length))}</span>
          </div>
          {channels.map(c => (
            <button
              key={c.key}
              type="button"
              onClick={() => onSelect(c.key)}
              className={`flex items-center gap-3 rounded-lg px-2.5 py-2 text-left min-w-0 ${
                c.key === selectedKey ? "bg-[rgb(var(--accent-rgb)/0.1)]" : "hover:bg-white/5"
              } ${c.paused ? "opacity-60" : ""}`}
            >
              <ChannelAvatar name={c.name} avatar={c.avatar} size={30} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-white truncate">{c.name}</span>
                <StatusLine status={channelStatus(c, t)} />
              </span>
            </button>
          ))}
        </div>
        {channel && <ChannelDetail key={channel.key} channel={channel} onGone={onBack} />}
      </div>
    </div>
  );
}

function ChannelDetail({ channel, onGone }: { channel: FollowChannel; onGone: () => void }) {
  const { t } = useI18n();
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const [menu, setMenu] = useState<"profile" | "pause" | "more" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
  const profileRef = useRef<HTMLButtonElement>(null);
  const pauseRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const youtube = channel.site === "youtube";
  const key = channel.key;
  const hasNew = channel.unseenBadge > 0;

  // Looking at the channel puts its "N new" out, also for videos that arrive while it is open.
  useEffect(() => {
    if (hasNew) void ipc.follow.viewed({ key }).catch(() => {});
  }, [key, hasNew]);

  const set = (patch: ChannelPatch) => {
    setChangeError(null);
    void ipc.follow
      .set({ key, patch })
      .catch(err => setChangeError(t("follow.changeFailed").replace("{error}", followErrorMessage(err, t))));
  };
  const pickFolder = async () => {
    const picked = await ipc.selectOutput().catch(() => null);
    if (picked) set({ folder: { custom: picked } });
  };
  const close = () => setMenu(null);
  const folder = channel.folder;

  return (
    <div className="flex-1 min-w-0 w-full rounded-xl border border-[var(--line)] bg-[var(--bg-card)]">
      <div className="flex flex-wrap items-center gap-3 p-4 border-b border-[var(--line)]">
        <ChannelAvatar name={channel.name} avatar={channel.avatar} />
        <div className="flex-1 min-w-[160px]">
          <h3 className="text-white font-semibold truncate">{channel.name}</h3>
          <div className="text-[12px] text-gray-400 truncate">{channel.url.replace(/^https?:\/\/(www\.)?/, "")}</div>
        </div>
        <span className="text-[13px] text-gray-400">{t("follow.profile")}</span>
        <button
          ref={profileRef}
          type="button"
          onClick={() => setMenu(m => (m === "profile" ? null : "profile"))}
          className="flex items-center gap-1 rounded-lg bg-white/5 px-3 py-1.5 text-[13px] text-white hover:bg-white/10 max-w-[180px]"
        >
          <span className="truncate">{profiles.find(p => p.id === channel.profileId)?.name ?? channel.profileId}</span>
          <ChevronDown size={14} className="shrink-0" />
        </button>
        <DropdownMenu
          open={menu === "profile"}
          anchorRef={profileRef}
          onClose={close}
          width={220}
          items={profiles.map(p => ({
            key: p.id,
            label: p.name,
            active: p.id === channel.profileId,
            onSelect: () => p.id !== channel.profileId && set({ profileId: p.id })
          }))}
        />
        {channel.paused ? (
          <button
            type="button"
            onClick={() => void ipc.follow.resume({ key }).catch(() => {})}
            className="flex items-center gap-1.5 rounded-full border border-[var(--accent)] px-3 py-1.5 text-[13px] text-[var(--accent)] hover:bg-[rgb(var(--accent-rgb)/0.1)]"
          >
            <Play size={14} />
            {t("follow.resume")}
          </button>
        ) : (
          <button
            ref={pauseRef}
            type="button"
            onClick={() => setMenu(m => (m === "pause" ? null : "pause"))}
            className="flex items-center gap-1.5 rounded-full border border-[var(--accent)] px-3 py-1.5 text-[13px] text-[var(--accent)] hover:bg-[rgb(var(--accent-rgb)/0.1)]"
          >
            <Pause size={14} />
            {t("follow.pause")}
          </button>
        )}
        <PauseMenu
          open={menu === "pause"}
          anchorRef={pauseRef}
          onClose={close}
          onPick={choice => void ipc.follow.pause({ key, choice }).catch(() => {})}
        />
        <button
          ref={moreRef}
          type="button"
          aria-label={t("follow.more")}
          title={t("follow.more")}
          onClick={() => setMenu(m => (m === "more" ? null : "more"))}
          className="rounded-md p-1.5 text-gray-300 hover:bg-white/5 hover:text-white"
        >
          <MoreHorizontal size={18} />
        </button>
        <DropdownMenu
          open={menu === "more"}
          anchorRef={moreRef}
          onClose={close}
          width={250}
          items={[
            { key: "sub", label: t("follow.folder.sub"), active: folder === "channelSubfolder", onSelect: () => set({ folder: "channelSubfolder" }) },
            { key: "itself", label: t("follow.folder.itself"), active: folder === "downloadFolder", onSelect: () => set({ folder: "downloadFolder" }) },
            { key: "pick", label: t("follow.folder.pick"), active: typeof folder === "object", onSelect: () => void pickFolder() },
            { key: "shorts", label: t("follow.shorts"), active: channel.shorts, disabled: !youtube, onSelect: () => set({ shorts: !channel.shorts }) },
            { key: "live", label: t("follow.live"), active: channel.liveRecordings, disabled: !youtube, onSelect: () => set({ liveRecordings: !channel.liveRecordings }) },
            { key: "unfollow", label: t("follow.unfollow"), danger: true, onSelect: () => setConfirming(true) }
          ]}
        />
      </div>

      {changeError && (
        <div role="alert" className="px-4 py-2 text-[13px] text-warn break-words border-b border-[var(--line)]">
          {changeError}
        </div>
      )}

      {channel.videos.length === 0 ? (
        <div className="p-6 text-center text-[13px] text-gray-500">{t("follow.noVideos")}</div>
      ) : (
        <ul aria-label={channel.name} className="divide-y divide-[var(--line)]">
          {channel.videos.map(video => (
            <VideoLine key={video.id} video={video} onDownload={() => void ipc.follow.retry({ key, videoId: video.id }).catch(() => {})} />
          ))}
        </ul>
      )}

      {confirming && (
        <ConfirmUnfollow
          name={channel.name}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void ipc.follow.remove({ key }).catch(() => {});
            onGone();
          }}
        />
      )}
    </div>
  );
}

function VideoLine({ video, onDownload }: { video: VideoRow; onDownload: () => void }) {
  const { t, lang } = useI18n();
  const percent = useDownloads(s => (video.jobId ? s.items.find(i => i.id === video.jobId)?.percent : undefined));
  const date =
    video.published !== null
      ? new Date(video.published * 1000).toLocaleDateString(lang === "turkish" ? "tr-TR" : "en-GB", { day: "numeric", month: "short", year: "numeric" })
      : null;

  let label: string;
  let action: "download" | "retry" | null = null;
  let tone = "text-gray-400";
  const state = video.state;
  if (typeof state === "object") {
    label = KNOWN_ERRORS.includes(state.error) ? t(`follow.error.${state.error}`) : t("follow.state.error");
    action = "retry";
    tone = "text-warn";
  } else if (state === "downloading") {
    label = t("follow.state.downloading").replace("{percent}", String(Math.round(percent ?? 0)));
    tone = "text-[var(--accent)]";
  } else {
    label = t(`follow.state.${state}`);
    if (state === "done") tone = "text-[var(--accent)]";
    if (state === "pausedWindow") action = "download";
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3 min-w-0">
      {isSafeThumbUrl(video.thumb) ? (
        <img src={video.thumb ?? undefined} alt="" className="w-[96px] h-[54px] rounded-md object-cover shrink-0" />
      ) : (
        <div aria-hidden className="w-[96px] h-[54px] rounded-md bg-white/5 shrink-0" />
      )}
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-white truncate">{video.title ?? video.url}</div>
        {date && <div className="text-[12px] text-gray-500">{date}</div>}
      </div>
      <span className={`flex items-center gap-1 text-[13px] shrink-0 ${tone}`} title={typeof state === "object" ? state.error : undefined}>
        {state === "done" && <Check size={14} />}
        {label}
      </span>
      {action && (
        <button
          type="button"
          onClick={onDownload}
          className="shrink-0 rounded-md bg-white/5 px-2 py-1 text-[13px] text-white hover:bg-white/10"
        >
          {t(action === "retry" ? "follow.retry" : "follow.download")}
        </button>
      )}
    </li>
  );
}

function ConfirmUnfollow({ name, onCancel, onConfirm }: { name: string; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 no-drag p-4">
      <div role="alertdialog" className="bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-md p-6 space-y-4">
        <p className="text-sm text-gray-200 leading-relaxed">{t("follow.unfollowQuestion").replace("{name}", name)}</p>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30">
            {t("follow.cancel")}
          </button>
          <button type="button" onClick={onConfirm} className="px-4 py-2 rounded-lg bg-danger text-white hover:brightness-110">
            {t("follow.unfollow")}
          </button>
        </div>
      </div>
    </div>
  );
}
