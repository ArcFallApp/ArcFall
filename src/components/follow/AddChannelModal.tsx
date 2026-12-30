import { useEffect, useRef, useState } from "react";
import { ChevronDown, Folder, Plus, X } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { ipc } from "../../lib/ipc";
import { useFollow } from "../../features/follow/followStore";
import { channelUrl } from "../../features/follow/channelUrl";
import { selectActiveProfile, selectApp, useSettingsStore } from "../../features/settings/useSettingsStore";
import type { FolderChoice, FollowProbe, OldVideos } from "../../features/follow/types";
import { DropdownMenu } from "../ui/DropdownMenu";
import { followErrorMessage } from "../../features/follow/followErrorMessage";
import { ChannelAvatar } from "./ChannelCard";
import { TrayHint } from "../app/TrayHint";

const OLD: OldVideos[] = ["onlyNew", "last5", "all"];
const YOUTUBE = /^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com|youtu\.be)\//i;
const LOOKUP_DELAY_MS = 400;

type Lookup =
  | { kind: "idle" }
  | { kind: "looking" }
  | { kind: "notChannel" }
  | { kind: "failed" }
  | { kind: "found"; probe: FollowProbe };

/**
 * "Add channel": the link is looked up (name, video count), then older videos, Shorts / live
 * recordings, profile and folder are chosen. Opened through `useFollow.openAdd(url)`. After the
 * first channel it offers, once, to keep ArcFall running in the tray.
 */
export function AddChannelModal() {
  const { t } = useI18n();
  const addUrl = useFollow(s => s.addUrl);
  const [trayHint, setTrayHint] = useState(false);
  return (
    <>
      {addUrl !== null && <AddChannelWindow key="add" initialUrl={addUrl} onAddedFirst={() => setTrayHint(true)} />}
      {trayHint && (
        <TrayHint
          message={t("follow.trayHint")}
          onShown={() => {
            void ipc.follow.trayHintShown().catch(() => {});
            setTrayHint(false);
          }}
        />
      )}
    </>
  );
}

function AddChannelWindow({ initialUrl, onAddedFirst }: { initialUrl: string; onAddedFirst: () => void }) {
  const { t } = useI18n();
  const closeAdd = useFollow(s => s.closeAdd);
  const profiles = useSettingsStore(s => s.view?.profiles ?? []);
  const activeProfile = useSettingsStore(selectActiveProfile);

  const [url, setUrl] = useState(initialUrl);
  const [profileId, setProfileId] = useState(activeProfile?.id ?? profiles[0]?.id ?? "");
  const [lookup, setLookup] = useState<Lookup>({ kind: "idle" });
  const [oldVideos, setOldVideos] = useState<OldVideos>("onlyNew");
  const [shorts, setShorts] = useState(false);
  const [live, setLive] = useState(false);
  /** null = the default the look-up suggests. */
  const [folder, setFolder] = useState<FolderChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const profileRef = useRef<HTMLButtonElement>(null);
  const folderRef = useRef<HTMLButtonElement>(null);

  // Look the link up once typing stops; a later answer replaces an earlier one, never the reverse.
  useEffect(() => {
    const link = url.trim();
    if (!/^https?:\/\/\S+$/i.test(link) || !profileId) {
      setLookup({ kind: "idle" });
      return;
    }
    if (YOUTUBE.test(link) && !channelUrl(link)) {
      setLookup({ kind: "notChannel" });
      return;
    }
    let stale = false;
    setLookup({ kind: "looking" });
    const timer = setTimeout(() => {
      ipc.follow
        .probe({ url: link, profileId })
        .then(probe => !stale && setLookup({ kind: "found", probe }))
        .catch(() => !stale && setLookup({ kind: "failed" }));
    }, LOOKUP_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [url, profileId]);

  const probe = lookup.kind === "found" ? lookup.probe : null;
  const youtube = probe ? probe.info.site === "youtube" : true;
  const chosenFolder: FolderChoice = folder ?? (probe?.templateMakesFolder ? "downloadFolder" : "channelSubfolder");
  const outputDir = profiles.find(p => p.id === profileId)?.settings.outputDir ?? "";
  const count = probe?.info.count ?? null;
  const canFollow = !!probe && !probe.followed && !busy;

  // Escape closes the window, unless one of its menus is open (that menu takes it).
  const menuOpen = profileOpen || folderOpen;
  useEffect(() => {
    if (menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAdd();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen, closeAdd]);

  const pickFolder = async () => {
    const picked = await ipc.selectOutput().catch(() => null);
    if (picked) setFolder({ custom: picked });
  };

  const follow = async () => {
    if (!probe) return;
    const firstChannel = (useFollow.getState().state?.channels.length ?? 0) === 0;
    setBusy(true);
    setError(null);
    try {
      await ipc.follow.add({
        url: url.trim(),
        profileId,
        oldVideos,
        shorts: youtube && shorts,
        liveRecordings: youtube && live,
        folder: chosenFolder
      });
      closeAdd();
      const app = selectApp(useSettingsStore.getState());
      const hintShown = useFollow.getState().state?.trayHintShown ?? false;
      if (firstChannel && app && !app.closeToTray && !hintShown) onAddedFirst();
    } catch (err) {
      setError(t("follow.addFailed").replace("{error}", followErrorMessage(err, t)));
      setBusy(false);
    }
  };

  const folderLine = () => {
    if (typeof chosenFolder === "object") return <span>{chosenFolder.custom}</span>;
    if (chosenFolder === "downloadFolder") return <span>{outputDir}</span>;
    return (
      <span>
        {outputDir ? `${outputDir}\\` : ""}
        <span className="text-[var(--accent)]">{probe?.info.name ?? "…"}</span>
      </span>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 no-drag p-4">
      <div
        role="dialog"
        aria-labelledby="follow-add-title"
        className="bg-[var(--bg-card)] border border-[var(--line)] rounded-2xl shadow-[0_18px_36px_rgba(0,0,0,0.45)] w-full max-w-[480px] max-h-full overflow-y-auto p-5 flex flex-col gap-4"
      >
        <div className="flex items-center">
          <h2 id="follow-add-title" className="flex-1 text-lg font-semibold text-white">
            {t("follow.addTitle")}
          </h2>
          <button type="button" aria-label={t("follow.cancel")} onClick={closeAdd} className="text-gray-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <input
          autoFocus
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder={t("follow.linkPlaceholder")}
          className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg-field)] px-3 py-2.5 text-sm text-white outline-none focus:border-[var(--accent)]"
        />

        {lookup.kind === "found" ? (
          <div className="flex items-center gap-3">
            <ChannelAvatar name={lookup.probe.info.name} avatar={lookup.probe.info.avatar} size={34} />
            <div className="min-w-0 flex-1">
              <div className="text-white font-semibold truncate">{lookup.probe.info.name}</div>
              {count !== null && <div className="text-[12px] text-gray-400">{t("follow.videoCount").replace("{count}", String(count))}</div>}
            </div>
            {lookup.probe.followed && <span className="text-[13px] text-gray-400">{t("follow.following")}</span>}
          </div>
        ) : lookup.kind !== "idle" ? (
          <div className={`text-[13px] ${lookup.kind === "looking" ? "text-gray-400" : "text-warn"}`}>
            {t(lookup.kind === "looking" ? "follow.looking" : lookup.kind === "notChannel" ? "follow.notChannel" : "follow.probeFailed")}
          </div>
        ) : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">{t("follow.oldVideos")}</legend>
          {OLD.map(choice => (
            <label
              key={choice}
              className={`flex gap-3 rounded-lg border px-3 py-2.5 cursor-pointer ${
                oldVideos === choice ? "border-[var(--accent)] bg-[rgb(var(--accent-rgb)/0.06)]" : "border-[var(--line)]"
              }`}
            >
              <input
                type="radio"
                name="follow-old"
                checked={oldVideos === choice}
                onChange={() => setOldVideos(choice)}
                className="mt-1 accent-[var(--accent)]"
              />
              <span>
                <span className="block text-sm font-semibold text-white">{t(`follow.old.${choice}`)}</span>
                <span className="block text-[12px] text-gray-400">{t(`follow.old.${choice}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">{t("follow.alsoGet")}</legend>
          <div className={`grid grid-cols-2 gap-3 ${youtube ? "" : "opacity-50"}`}>
            {[
              { label: t("follow.shorts"), hint: t("follow.shortsHint"), value: shorts, set: setShorts },
              { label: t("follow.live"), hint: t("follow.liveHint"), value: live, set: setLive }
            ].map(box => (
              <label key={box.label} className={`flex gap-2 ${youtube ? "cursor-pointer" : "cursor-not-allowed"}`}>
                <input
                  type="checkbox"
                  disabled={!youtube}
                  checked={youtube && box.value}
                  onChange={e => box.set(e.target.checked)}
                  className="mt-1 accent-[var(--accent)]"
                />
                <span>
                  <span className="block text-sm font-semibold text-white">{box.label}</span>
                  <span className="block text-[12px] text-gray-400">{box.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex items-center gap-3">
          <span className="flex-1 text-sm text-gray-300">{t("follow.profile")}</span>
          <button
            ref={profileRef}
            type="button"
            onClick={() => setProfileOpen(o => !o)}
            className="flex items-center gap-1 rounded-lg bg-white/5 px-3 py-1.5 text-[13px] text-white hover:bg-white/10 max-w-[60%]"
          >
            <span className="truncate">{profiles.find(p => p.id === profileId)?.name ?? profileId}</span>
            <ChevronDown size={14} className="shrink-0" />
          </button>
          <DropdownMenu
            open={profileOpen}
            anchorRef={profileRef}
            onClose={() => setProfileOpen(false)}
            width={220}
            items={profiles.map(p => ({ key: p.id, label: p.name, active: p.id === profileId, onSelect: () => setProfileId(p.id) }))}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm text-gray-300">{t("follow.folder")}</span>
          <div className="flex items-center gap-2 rounded-lg border border-[var(--line)] px-3 py-2 text-[13px] text-white min-w-0">
            <Folder size={15} className="shrink-0 text-gray-400" />
            <span className="flex-1 min-w-0 truncate">{folderLine()}</span>
            <button
              ref={folderRef}
              type="button"
              onClick={() => setFolderOpen(o => !o)}
              className="shrink-0 rounded-md bg-white/5 px-2 py-1 hover:bg-white/10"
            >
              {t("follow.change")}
            </button>
            <DropdownMenu
              open={folderOpen}
              anchorRef={folderRef}
              onClose={() => setFolderOpen(false)}
              width={240}
              items={[
                { key: "sub", label: t("follow.folder.sub"), active: chosenFolder === "channelSubfolder", onSelect: () => setFolder("channelSubfolder") },
                { key: "itself", label: t("follow.folder.itself"), active: chosenFolder === "downloadFolder", onSelect: () => setFolder("downloadFolder") },
                { key: "pick", label: t("follow.folder.pick"), active: typeof chosenFolder === "object", onSelect: () => void pickFolder() }
              ]}
            />
          </div>
          {probe?.templateMakesFolder && <span className="text-[12px] text-gray-400">{t("follow.folder.templateNote")}</span>}
        </div>

        {error && <div className="text-[13px] text-warn break-words">{error}</div>}

        <div className="flex justify-end gap-3">
          <button type="button" onClick={closeAdd} className="px-4 py-2 rounded-lg border border-white/10 text-gray-200 hover:border-white/30">
            {t("follow.cancel")}
          </button>
          <button
            type="button"
            disabled={!canFollow}
            onClick={() => void follow()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-fill)] text-white hover:brightness-110 disabled:opacity-40 disabled:pointer-events-none"
          >
            <Plus size={15} />
            {t("follow.follow")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** After the first channel: "Keep running in the tray when you close the window?" Asked once. */
