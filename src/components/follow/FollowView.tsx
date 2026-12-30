import { useRef, useState } from "react";
import { ChevronDown, Plus, RefreshCw } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { ipc } from "../../lib/ipc";
import { sortChannels, useFollow } from "../../features/follow/followStore";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import type { FollowInterval } from "../../features/follow/types";
import { DropdownMenu } from "../ui/DropdownMenu";
import { ChannelCard } from "./ChannelCard";
import { ChannelPage } from "./ChannelPage";

const INTERVALS: FollowInterval[] = ["m30", "h1", "h3", "h6", "d1"];

export { sortChannels };

/** The wifi page: the card grid (channels, how often they are checked, "+ Add channel"); a card
 *  opens the two-column channel page. */
export function FollowView() {
  const { t } = useI18n();
  const state = useFollow(s => s.state);
  const openKey = useFollow(s => s.openKey);
  const setOpenKey = useFollow(s => s.setOpenKey);
  const openAdd = useFollow(s => s.openAdd);
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const [intervalOpen, setIntervalOpen] = useState(false);
  const intervalRef = useRef<HTMLButtonElement>(null);

  const channels = sortChannels(state?.channels ?? []);
  const interval = state?.interval ?? "h1";
  const profileName = (id: string) => profiles.find(p => p.id === id)?.name ?? id;

  if (openKey && channels.some(c => c.key === openKey)) {
    return <ChannelPage selectedKey={openKey} onSelect={setOpenKey} onBack={() => setOpenKey(null)} />;
  }

  return (
    <div className="w-full max-w-[1040px] mx-auto px-6 py-6 flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <h2 className="text-lg font-semibold text-white">{t("follow.title")}</h2>
          <p className="text-[13px] text-gray-400">{t("follow.subtitle")}</p>
        </div>
        <span className="text-[13px] text-gray-400">{t("follow.intervalLabel")}</span>
        <button
          ref={intervalRef}
          type="button"
          onClick={() => setIntervalOpen(o => !o)}
          className="flex items-center gap-1 rounded-lg bg-white/5 px-3 py-1.5 text-[13px] text-white hover:bg-white/10"
        >
          {t(`follow.interval.${interval}`)}
          <ChevronDown size={14} />
        </button>
        <DropdownMenu
          open={intervalOpen}
          anchorRef={intervalRef}
          onClose={() => setIntervalOpen(false)}
          items={INTERVALS.map(value => ({
            key: value,
            label: t(`follow.interval.${value}`),
            active: value === interval,
            onSelect: () => void ipc.follow.interval({ interval: value }).catch(() => {})
          }))}
        />
        <button
          type="button"
          onClick={() => void ipc.follow.checkNow().catch(() => {})}
          className="flex items-center gap-1.5 rounded-full border border-[var(--accent)] px-3 py-1.5 text-[13px] text-[var(--accent)] hover:bg-[rgb(var(--accent-rgb)/0.1)]"
        >
          <RefreshCw size={14} />
          {t("follow.checkNow")}
        </button>
      </div>

      <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
        <button
          type="button"
          onClick={() => openAdd()}
          className="rounded-xl border border-dashed border-white/15 hover:border-[var(--accent)] min-h-[150px] flex flex-col items-center justify-center gap-1 text-center px-4"
        >
          <Plus size={22} className="text-[var(--accent)]" />
          <span className="text-[var(--accent)] font-semibold">{t("follow.addTitle")}</span>
          <span className="text-[12px] text-gray-500">{t("follow.addHint")}</span>
        </button>
        {channels.map(channel => (
          <ChannelCard
            key={channel.key}
            channel={channel}
            profileName={profileName(channel.profileId)}
            onOpen={() => setOpenKey(channel.key)}
            onDecide={download => void ipc.follow.decide({ key: channel.key, download }).catch(() => {})}
          />
        ))}
      </div>
    </div>
  );
}
