import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { ipc } from "../../lib/ipc";
import { forgetInRust } from "./forgetInRust";
import { reportError } from "../../lib/errorHandler";
import { downloadErrorText, offersCookieRetry, offersFormatPick, ytdlpFromSystem } from "../../lib/downloadErrorMessage";
import { useDependencyStore } from "../dependencies/useDependencyStore";
import { isQueueBusy } from "../dependencies/dependencyModel";
import { useDownloads } from "../../store/useDownloads";
import { settingsErrorMessage } from "../../lib/settingsErrorMessage";
import { useSettingsStore } from "../settings/useSettingsStore";
import type { ChosenCookieBrowser } from "../../components/app/CookieBrowserMenu";
import type { DownloadFormat, DownloadItem } from "../../types";
import type { FormatChoice, Profile, SectionsChoice, VideoAnswer } from "../../lib/ipc/types";
import { currentAskMode, currentPartsMode, useAskFormat, type AskRequest } from "../askFormat/useAskFormat";
import type { AppState, ModalKey } from "../../state/appState";

const FINISHED_STATUSES = new Set(["completed", "error", "cancelled"]);

/** How a link is sent. `skipRule`: the user switched Smart Mode off for the link on screen (its chip).
 * `shownProfileId`: the profile the bar showed when the user pressed download.
 * `profileId`: the profile a card's first try used; a retry reuses it and asks no rule. */
type StartOptions = {
  skipRule?: boolean;
  shownProfileId?: string;
  profileId?: string;
  /** The browser Rust sends cookies from when the profile list in hand is older (a cookie retry). */
  cookiesBrowser?: ChosenCookieBrowser;
  /** The format window's choice: the card and yt-dlp use it instead of the profile's quality. */
  choice?: FormatChoice;
  /** The parts window's choice: each part downloads as its own file. */
  sections?: SectionsChoice;
  /** The title and thumbnail a window already read: the card shows them at once. */
  preview?: { title: string | null; thumb: string | null };
  /** Start with the profile without asking for a format (a playlist, "Download with profile"). */
  skipAsk?: boolean;
  /** Called once the card is made (not when the folder check stops the start). */
  onCardMade?: () => void;
  /** A link the format window answered: `profileId` is the one chosen when it was sent, not a
   * retry's, so a profile the user did not see is still announced. */
  asked?: boolean;
  /** "Try without downloading" (Expert): yt-dlp runs with --simulate. No rule, no format window,
   * no chosen format: the profile as it is (the active one, or a retry's). */
  dryRun?: boolean;
};

type SetField =<K extends keyof AppState>(field: K, value: AppState[K]) => void;

type PushNotification = (notification: {
  id?: string;
  message: string;
  type: "success" | "error" | "warning";
  placement?: "top" | "bottom";
  durationMs?: number;
}) => void;

type Notify = (message: string, type?: "success" | "error" | "warning") => void;

type UseDownloadActionsParams = {
  state: AppState;
  items: DownloadItem[];
  /** The active profile; downloads start with it (Rust reads its settings). */
  activeProfile: Profile | null;
  /** The active profile's folder, or the default folder when it has none. */
  outputDir: string;
  /** Where a profile without a folder downloads (Rust fills it in the same way). */
  defaultOutput?: string;
  /** Smart Mode's switch and the profiles a rule can pick from. */
  smartMode?: boolean;
  profiles?: Profile[];
  metaThumb: string | null;
  metaDisplayTitle: string;
  t: (key: string) => string;
  pushNotification: PushNotification;
  upsertItem: (item: Partial<DownloadItem> & { id: string }) => void;
  removeItem: (id: string) => void;
  ignoredIds: MutableRefObject<Set<string>>;
  openModal: (modal: ModalKey) => void;
  closeModal: (modal: ModalKey) => void;
  notify: Notify;
  setField: SetField;
};

export const useDownloadActions = ({
  state,
  items,
  activeProfile,
  outputDir,
  defaultOutput = "",
  smartMode = false,
  profiles = [],
  metaThumb,
  metaDisplayTitle,
  t,
  pushNotification,
  upsertItem,
  removeItem,
  ignoredIds,
  openModal,
  closeModal,
  notify,
  setField
}: UseDownloadActionsParams) => {
  const waitingForSettings = useRef<Array<[string, string | undefined, StartOptions | undefined]>>([]);
  const startDownloadFromUrl = useCallback(
    async (targetUrl: string, providedId?: string, opts?: StartOptions) => {
      if (!targetUrl) return;
      if (!activeProfile) {
        // The settings are still loading (a link from the clipboard or a second start this early):
        // kept here and started by the effect below once the active profile is known.
        // A second click on the same link while waiting would otherwise start it twice.
        if (!waitingForSettings.current.some(([url]) => url === targetUrl)) {
          waitingForSettings.current.push([targetUrl, providedId, opts]);
        }
        return;
      }
      // Smart Mode: the first matching rule picks the profile (asked again here, so a link that
      // never showed a chip, e.g. from the clipboard, follows the rules too). Any failure → active.
      // A retry keeps the profile of its first try (the active one if that profile is gone).
      let profile = activeProfile;
      const retry = opts?.profileId !== undefined;
      const dryRun = opts?.dryRun === true;
      if (retry) {
        profile = profiles.find(p => p.id === opts.profileId) ?? activeProfile;
      } else if (smartMode && !opts?.skipRule && !dryRun) {
        try {
          const found = await ipc.matchUrlRule({ url: targetUrl, ignoreSwitch: false });
          const ruled = found ? profiles.find(p => p.id === found.profileId) : undefined;
          if (ruled) profile = ruled;
        } catch {
          // keep the active profile
        }
      }
      // The active profile's folder is the one the app keeps checked (state.pathExists); another
      // profile's (a rule's, a retry's) is checked now.
      const ownFolder = profile.id === activeProfile.id;
      const targetDir = ownFolder ? outputDir : profile.settings.outputDir || defaultOutput;
      const folderOk =
        Boolean(targetDir) &&
        (ownFolder ? state.pathExists : await ipc.pathExists({ path: targetDir }).catch(() => false));
      if (!folderOk) {
        pushNotification({
          id: `path-${Date.now()}`,
          message: t("notification.messages.output"),
          type: "warning"
        });
        // The folder window edits the profile the bar shows: open it only when that is this one.
        if (profile.id === (opts?.shownProfileId ?? activeProfile.id)) openModal("path");
        return;
      }
      // "Ask for format": the mode is read now, when the link is sent. The link waits for the
      // format window with the profile chosen above (its folder checked first); no card until a format is chosen.
      // A retry never asks (it restarts what was asked for).
      // Say which profile was used when the user could not see it: a link sent from the bar
      // before its chip caught up (or with a stale one), or a link that was never on screen.
      const seen = opts?.shownProfileId ?? (targetUrl === state.url ? profile.id : activeProfile.id);
      const steps = { parts: currentPartsMode() !== "off", format: currentAskMode() !== "off" };
      if (!opts?.choice && !opts?.sections && !opts?.skipAsk && !retry && !dryRun && (steps.parts || steps.format)) {
        useAskFormat.getState().enqueue({
          url: targetUrl,
          profileId: profile.id,
          ...(providedId ? { id: providedId } : {}),
          shownProfileId: seen,
          steps
        });
        return;
      }
      const tempId = providedId || (crypto.randomUUID?.() ?? `${Date.now()}`);
      // The card's first look; same rule as Rust's job_format_and_quality.
      // A chosen format: Rust's start_download uses its container and label the same way.
      const choice = dryRun ? undefined : opts?.choice;
      const sections = dryRun ? undefined : opts?.sections;
      const { audioOnly, audioFormat, quality } = profile.settings;
      const effectiveFormat = (choice ? choice.container : audioOnly ? audioFormat : "mp4") as DownloadFormat;
      const effectiveQuality = choice ? choice.label : audioOnly ? "bestaudio/best" : quality;
      // Same rule as Rust's ProfileSettings::browser_cookies.
      const { cookiesFromBrowser, cookiesBrowser } = profile.settings;
      const runBrowser =
        opts?.cookiesBrowser ?? (cookiesFromBrowser && cookiesBrowser !== "none" ? cookiesBrowser : undefined);
      // The window already read the title and thumbnail: the card shows them at once.
      const initialTitle = choice?.title || opts?.preview?.title || "~";
      const initialThumb = choice?.thumb || opts?.preview?.thumb || null;

      upsertItem({
        id: tempId,
        url: targetUrl,
        format: effectiveFormat,
        quality: effectiveQuality,
        title: initialTitle,
        thumb: initialThumb,
        status: "metadata",
        percent: 100,
        outputDir: targetDir,
        profileId: profile.id,
        formatChoice: choice,
        sections,
        cookiesBrowser: runBrowser,
        cookieRetry: false,
        formatPick: false,
        ytdlpUpdate: false,
        paused: false,
        ...(dryRun ? { dryRun: true } : {})
      });
      opts?.onCardMade?.();
      try {
        const job = await ipc.startDownload({
          id: tempId,
          url: targetUrl,
          profileId: profile.id,
          ...(choice ? { formatChoice: choice } : {}),
          ...(sections ? { sections } : {}),
          ...(dryRun ? { dryRun: true } : {})
        });
        // What Rust really sends wins over the guess above (🍪 may have changed a moment ago).
        if (job.cookiesBrowser !== undefined) {
          const sent = job.cookiesBrowser ?? undefined;
          const card = useDownloads.getState().items.find(i => i.id === tempId);
          // yt-dlp may have failed before this answer came: its message was read with the guess.
          if (sent !== runBrowser && card?.status === "error" && card.rawError && !card.componentIssue) {
            const ctx = { cookiesBrowser: sent, ytdlpFromSystem: ytdlpFromSystem(useDependencyStore.getState().scan?.tools) };
            upsertItem({
              id: tempId,
              cookiesBrowser: sent,
              error: downloadErrorText(card.rawError, ctx, t) ?? card.rawError,
              cookieRetry: offersCookieRetry(card.rawError, ctx)
            });
          } else {
            upsertItem({ id: tempId, cookiesBrowser: sent });
          }
        }
        pushNotification({
          id: job.id,
          message: t(dryRun ? "notification.messages.trialStarted" : "notification.messages.downloadStarted"),
          type: "success"
        });
        if ((!retry || opts?.asked) && profile.id !== seen) {
          // A function replacement: a name with $& or $' must not be read as a pattern.
          notify(t("smart.notify.using").replace("{name}", () => profile.name));
        }
        // A trial is started from a card: the link the user is typing in the bar stays.
        if (targetUrl === state.url && !dryRun) {
          setField("url", "");
        }
      } catch (err: any) {
        const raw = reportError(err, { source: "manual", info: targetUrl });
        const message = downloadErrorText(raw, { cookiesBrowser: runBrowser }, t) ?? raw;
        pushNotification({
          id: `err-${Date.now()}`,
          message: message || t("notification.messages.couldNotStartDownload"),
          type: "error"
        });
        upsertItem({
          id: tempId,
          status: "error",
          error: message,
          rawError: raw ?? undefined,
          cookieRetry: false,
          // A trial takes no format choice.
          formatPick: !dryRun && offersFormatPick(raw)
        });
      }
    },
    [
      state.pathExists,
      outputDir,
      defaultOutput,
      smartMode,
      profiles,
      activeProfile,
      notify,
      t,
      metaDisplayTitle,
      pushNotification,
      openModal,
      upsertItem,
      setField,
      state.url
    ]
  );
  useEffect(() => {
    if (!activeProfile || waitingForSettings.current.length === 0) return;
    const waiting = waitingForSettings.current;
    waitingForSettings.current = [];
    for (const [url, id, opts] of waiting) void startDownloadFromUrl(url, id, opts);
  }, [activeProfile, startDownloadFromUrl]);

  const handleDownload = async (opts?: Omit<StartOptions, "profileId">) => {
    if (!state.url) return;
    await startDownloadFromUrl(state.url, undefined, opts);
  };

  // The format window's answers for the request it shows (the head of the ask queue); each one
  // ends that request. A failed card's "Pick a format" restarts the card with the choice.
  const startAsked = async (req: AskRequest, choice: FormatChoice) => {
    if (req.restartId) {
      await oneAtATime(req.restartId, () => restartWithChoice(req, choice));
      return;
    }
    // Popped before starting (the window closes at once); "once" turns off only if a card is made.
    useAskFormat.getState().finishCurrent(false);
    await startDownloadFromUrl(req.url, req.id, {
      ...askedFrom(req),
      choice,
      ...(req.sections ? { sections: req.sections } : {}),
      onCardMade: cardMade
    });
  };

  // The parts window's answer (`sections` null: the whole video). With the format step still to
  // come the request stays first, carrying the answer; otherwise it starts now.
  const startAskedParts = async (req: AskRequest, sections: SectionsChoice | null, answer: VideoAnswer) => {
    if (req.steps.format) {
      useAskFormat.getState().advance({ sections: sections ?? undefined, answer });
      return;
    }
    useAskFormat.getState().finishCurrent(false);
    await startDownloadFromUrl(req.url, req.id, {
      ...askedFrom(req),
      ...(sections ? { sections } : { skipAsk: true }),
      preview: { title: answer.title, thumb: answer.thumb },
      onCardMade: cardMade
    });
  };

  const cardMade = () => useAskFormat.getState().noteCardMade();
  /** The start options of an answered request: its profile, announced if the user did not see it. */
  const askedFrom = (req: AskRequest): StartOptions => ({
    profileId: req.profileId,
    ...(req.shownProfileId !== undefined ? { asked: true, shownProfileId: req.shownProfileId } : {})
  });

  /** Starts the link with its profile, unasked. `playlist`: a pure playlist/channel link — no
   * format is asked for lists, so "once" stays on for the next single video. */
  const startAskedWithProfile = async (req: AskRequest, playlist: boolean) => {
    useAskFormat.getState().finishCurrent(false);
    if (playlist) notify(t(req.steps.parts ? "parts.notify.playlist" : "askFormat.notify.playlist"), "warning");
    if (req.restartId) {
      // A failed card's "Pick a format": the card restarts as its own Restart does (frozen copy).
      const id = req.restartId;
      const card = items.find(i => i.id === id) ?? ({ id, url: req.url, profileId: req.profileId } as DownloadItem);
      await handleRestart(card);
      return;
    }
    await startDownloadFromUrl(req.url, req.id, {
      ...askedFrom(req),
      skipAsk: true,
      ...(req.sections && !playlist ? { sections: req.sections } : {}),
      ...(playlist ? {} : { onCardMade: cardMade })
    });
  };

  // "Pick a format" on a card that failed for its format: the window opens with the card's profile.
  const handlePickFormat = (item: DownloadItem) => {
    // A trial takes no format choice: it is tried again as it was.
    if (item.dryRun) return handleRestart(item);
    useAskFormat.getState().enqueue({
      url: item.url,
      profileId: item.profileId ?? activeProfile?.id ?? "",
      id: item.id,
      restartId: item.id,
      steps: { parts: false, format: true }
    });
  };

  const handleRemove = (id: string) => {
    const item = items.find(i => i.id === id);
    // Only a live job needs the "cancel it?" confirmation; finished ones are removed directly.
    if (item && !FINISHED_STATUSES.has(item.status)) {
      setField("confirmId", id);
      return;
    }
    removeItem(id);
    ignoredIds.current.add(id);
    forgetInRust(id);
  };

  const confirmRemove = async () => {
    if (!state.confirmId) return;
    const targetId = state.confirmId;
    try {
      const ok = await ipc.cancelDownload({ id: targetId });
      if (!ok) {
        notify(t("notification.messages.removedNotConfirmedCancelled"), "warning");
      }
    } catch {
      notify(t("notification.messages.removedNotConfirmedCancelled"), "warning");
    }
    removeItem(targetId);
    ignoredIds.current.add(targetId);
    forgetInRust(targetId);
    setField("confirmId", null);
  };

  const cancelRemove = () => setField("confirmId", null);

  // Restarts exactly what was asked for: Rust reuses the settings the download first ran with,
  // whatever the profile says now. A card that never started has none, so it starts again with
  // the profile its first try chose (no rule is asked again); without one, like a new link.
  // Cards being restarted (plain or with cookies): a second click before Rust answers is ignored.
  const restarting = useRef(new Set<string>());
  const oneAtATime = async (id: string, run: () => Promise<void>) => {
    if (restarting.current.has(id)) return;
    restarting.current.add(id);
    try {
      await run();
    } finally {
      restarting.current.delete(id);
    }
  };

  const restartWithChoice = async (req: AskRequest, choice: FormatChoice) => {
    const id = req.restartId as string;
    // A restart makes no new card: "once" stays on for the next link.
    useAskFormat.getState().finishCurrent(false);
    let restarted: Awaited<ReturnType<typeof ipc.restartWithFormat>>;
    try {
      restarted = await ipc.restartWithFormat({
        id,
        formatId: choice.formatId,
        convert: choice.convert,
        container: choice.container,
        audioOnly: choice.audioOnly ?? false,
        label: choice.label
      });
    } catch {
      notify(t("notification.messages.restartedFailed"), "error");
      return;
    }
    if (!restarted) {
      // Nothing frozen for the card (it never started): start the link fresh with the choice.
      const card = items.find(i => i.id === id);
      const sections = req.sections ?? card?.sections;
      await startDownloadFromUrl(req.url, id, { profileId: req.profileId, choice, ...(sections ? { sections } : {}) });
      return;
    }
    upsertItem({
      id,
      format: choice.container as DownloadFormat,
      quality: choice.label,
      formatChoice: choice,
      status: "started",
      percent: 0,
      error: undefined,
      rawError: undefined,
      localPath: undefined,
      skipped: undefined,
      tvWarn: undefined,
      paused: false,
      cookieRetry: false,
      formatPick: false,
      ytdlpUpdate: false
    });
    notify(t("notification.messages.restartedDownload"));
  };

  // "Update and retry": looks for a newer yt-dlp, installs it and restarts the card. The install
  // is refused while anything else may run yt-dlp, so then nothing starts (the card says why).
  const handleUpdateAndRetry = (item: DownloadItem) => oneAtATime(item.id, () => updateAndRetry(item));
  const updateAndRetry = async (item: DownloadItem) => {
    const others = useDownloads.getState().items.filter(i => i.id !== item.id).map(i => i.status);
    if (useDependencyStore.getState().installing || isQueueBusy(others)) {
      notify(t("downloadCard.updateWaits"), "warning");
      return;
    }
    await useDependencyStore.getState().rescan(true);
    if (!useDependencyStore.getState().scan?.ytdlpUpdate) {
      // Nothing newer: retrying would fail the same way, so the button goes.
      upsertItem({ id: item.id, ytdlpUpdate: false });
      notify(t("notification.messages.ytdlpAlreadyLatest"), "warning");
      return;
    }
    const outcomes = await useDependencyStore.getState().install();
    const ytdlp = outcomes.find(o => o.tool === "ytdlp");
    if (!ytdlp?.ok) {
      notify(t(ytdlp?.error === "busy" ? "downloadCard.updateWaits" : "notification.messages.ytdlpUpdateFailed"), "error");
      return;
    }
    await restart(item);
  };

  /** "Try without downloading": the card's link, on a new trial card, with the active profile. */
  const handleDryRun = (item: DownloadItem) =>
    oneAtATime(`dry-run:${item.id}`, () => startDownloadFromUrl(item.url, undefined, { dryRun: true, skipAsk: true }));

  const handleRestart = (item: DownloadItem) => oneAtATime(item.id, () => restart(item));
  const restart = async (item: DownloadItem) => {
    let restarted: Awaited<ReturnType<typeof ipc.restartDownload>>;
    try {
      restarted = await ipc.restartDownload({ id: item.id });
    } catch {
      notify(t("notification.messages.restartedFailed"), "error");
      return;
    }
    if (!restarted) {
      // A restart is never asked for a format (it starts again what was asked for, a chosen
      // format included).
      const again: StartOptions = item.profileId ? { profileId: item.profileId } : { skipAsk: true };
      // A trial card stays a trial.
      const kind: StartOptions = item.dryRun
        ? { dryRun: true }
        : { ...(item.formatChoice ? { choice: item.formatChoice } : {}), ...(item.sections ? { sections: item.sections } : {}) };
      await startDownloadFromUrl(item.url, item.id, { ...again, ...kind });
      return;
    }
    upsertItem({
      id: item.id,
      thumb: item.thumb || metaThumb,
      status: "started",
      percent: 0,
      error: undefined,
      rawError: undefined,
      localPath: undefined,
      skipped: undefined,
      tvWarn: undefined,
      paused: false,
      cookieRetry: false,
      formatPick: false,
      ytdlpUpdate: false
    });
    notify(t(item.dryRun ? "notification.messages.trialRestarted" : "notification.messages.restartedDownload"));
  };

  // "Retry with cookies": Rust turns browser cookies on in the card's OWN profile (Smart Mode may
  // have picked another than the one shown) and restarts the frozen copy with them. Nothing
  // frozen: start the link fresh with that (now cookie-enabled) profile.
  const handleRetryWithCookies = (item: DownloadItem, browser?: ChosenCookieBrowser) =>
    oneAtATime(item.id, () => retryWithCookies(item, browser));
  const retryWithCookies = async (item: DownloadItem, browser?: ChosenCookieBrowser) => {
    const profileId = item.profileId;
    if (!profileId) return;
    let restarted: Awaited<ReturnType<typeof ipc.restartWithBrowserCookies>>;
    try {
      restarted = await ipc.restartWithBrowserCookies({ id: item.id, profileId, ...(browser ? { browser } : {}) });
    } catch (err) {
      const raw = reportError(err, { source: "manual", info: item.url });
      // Rust's own line is English: show it only when it has a translation (the log keeps it).
      notify(settingsErrorMessage(raw ?? "", t) ?? t("notification.messages.restartedFailed"), "error");
      // Rust saves cookies on to the profile before it checks the folder and queues the job, so
      // a later refusal can leave the profile on: reload so 🍪 and Settings show what is sent.
      // "Choose a browser" is refused before anything is saved.
      if (!/^Choose a browser for cookies first\./.test(raw ?? "")) void useSettingsStore.getState().load();
      return;
    }
    // The 🍪 button and Settings show the new state (no reload: see noteCookiesOn).
    useSettingsStore.getState().noteCookiesOn(profileId, restarted.browser);
    // The browser Rust now sends: the renderer's `profiles` may be a moment behind Settings.
    const usedBrowser = restarted.browser;
    if (!restarted.job) {
      await startDownloadFromUrl(item.url, item.id, {
        profileId,
        cookiesBrowser: usedBrowser,
        // A trial card stays a trial.
        ...(item.dryRun
          ? { dryRun: true }
          : { ...(item.formatChoice ? { choice: item.formatChoice } : {}), ...(item.sections ? { sections: item.sections } : {}) })
      });
      return;
    }
    upsertItem({
      id: item.id,
      thumb: item.thumb || metaThumb,
      status: "started",
      percent: 0,
      error: undefined,
      rawError: undefined,
      localPath: undefined,
      skipped: undefined,
      tvWarn: undefined,
      paused: false,
      cookiesBrowser: usedBrowser,
      cookieRetry: false,
      formatPick: false,
      ytdlpUpdate: false
    });
    notify(t(item.dryRun ? "notification.messages.trialRestarted" : "notification.messages.restartedDownload"));
  };

  const handleTogglePause = async (item: DownloadItem) => {
    const nextPaused = !item.paused;
    try {
      const fn = nextPaused ? ipc.pauseDownload : ipc.resumeDownload;

      if (!fn) {
        notify(t("notification.messages.wire"), "error");
        return;
      }

      const ok = await fn({ id: item.id });

      if (!ok) {
        notify(nextPaused ? t("notification.messages.couldNotPause") : t("notification.messages.couldNotResume"), "error");
        return;
      }

      // On resume the backend announces the real status (downloading, queued or still fetching
      // info), so only the paused flag is set here.
      upsertItem(nextPaused ? { id: item.id, paused: true, status: "paused" } : { id: item.id, paused: false });
      notify(nextPaused ? t("notification.messages.pausedDownload") : t("notification.messages.resumedDownload"));
    } catch {
      notify(nextPaused ? t("notification.messages.couldNotPause") : t("notification.messages.couldNotResume"), "error");
    }
  };

  const handleViewLog = (item: { id?: string | null }) => {
    if (!item?.id) return;
    ipc.openLogWindow({ id: item.id });
  };

  const handleRestartErrors = async () => {
    const errorItems = items.filter(i => i.status === "error");
    closeModal("filterMenu");
    if (errorItems.length === 0) {
      if (state.filterMenuNotify) notify(t("notification.messages.noFailed"));
      return;
    }
    for (const it of errorItems) {
      await handleRestart(it);
    }
    if (state.filterMenuNotify) notify(t("notification.messages.restartedFailed"));
  };

  const handleClearFinished = () => {
    const toRemove = items.filter(i => FINISHED_STATUSES.has(i.status));
    closeModal("filterMenu");
    if (toRemove.length === 0) {
      if (state.filterMenuNotify) notify(t("notification.messages.noCompleted"));
      return;
    }
    toRemove.forEach(it => {
      removeItem(it.id);
      forgetInRust(it.id);
    });
    if (state.filterMenuNotify) notify(t("notification.messages.clearedCompleted"));
  };

  const handleOpenLocation = async (dir?: string | null) => {
    const raw = (dir || outputDir || (await ipc.getDefaultOutput()))?.trim();
    if (!raw) {
      pushNotification({
        id: `loc-${Date.now()}`,
        message: t("notification.messages.download.unavailable"),
        type: "error"
      });
      return;
    }

    try {
      if (ipc.revealPath) {
        await ipc.revealPath({ path: raw });
        return;
      }
      await ipc.openPath({ path: raw });
    } catch {
      // best-effort fallback
      await ipc.openPath({ path: raw });
    }
  };

  // The line Rust built for this download; unknown after a relaunch (nothing is kept on disk).
  const handleCopyCommand = async (item: DownloadItem) => {
    let command: string | null = null;
    try {
      command = await ipc.getDownloadCommandLine({ id: item.id });
    } catch {
      command = null;
    }
    if (!command) {
      notify(t("notification.messages.commandLine.unavailable"), "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(command);
      pushNotification({
        id: `cmd-${Date.now()}`,
        message: command,
        type: "success"
      });
    } catch {
      notify(t("notification.messages.copyFailed"), "error");
    }
  };

  // "Play video / music": opens the finished file with the system's default app.
  const handlePlay = async (item: DownloadItem) => {
    const target = (item.localPath || "").trim();
    if (!target) {
      notify(t("notification.messages.filepath.unavailable"), "error");
      return;
    }
    const opened = await ipc.openPath({ path: target }).catch(() => false);
    if (!opened) {
      notify(t("notification.messages.openFileFailed"), "error");
    }
  };

  const handleDeleteFile = async (item: DownloadItem) => {
    const targetPath = item.localPath || "";
    const candidate = targetPath.trim();
    if (!candidate) {
      notify(t("notification.messages.filepath.unavailable"), "error");
      return;
    }

    const outcome = await ipc.deletePath({ path: candidate });
    if (outcome !== "deleted") {
      notify(
        t(outcome === "inUse" ? "notification.messages.delete.inUse" : "notification.messages.delete.file"),
        "error"
      );
      return;
    }

    removeItem(item.id);
    forgetInRust(item.id);
    notify(t("notification.messages.deleted.file"));
  };

  return {
    startDownloadFromUrl,
    startAsked,
    startAskedParts,
    startAskedWithProfile,
    handlePickFormat,
    handleDownload,
    handleRemove,
    confirmRemove,
    cancelRemove,
    handleRestart,
    handleDryRun,
    handleRetryWithCookies,
    handleUpdateAndRetry,
    handleTogglePause,
    handleViewLog,
    handleRestartErrors,
    handleClearFinished,
    handleOpenLocation,
    handleCopyCommand,
    handlePlay,
    handleDeleteFile
  };
};
