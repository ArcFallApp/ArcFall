import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Header } from "./components/app/Header";
import { AppControls } from "./components/app/AppControls";
import { AppContent } from "./components/app/AppContent";
import { AppModals } from "./components/app/AppModals";
import { ProfileSelector } from "./components/app/ProfileSelector";
import { filterProfiles } from "./features/settings/filterProfiles";
import { copyName } from "./components/app/CopyModal";
import { FooterStatus } from "./components/app/FooterStatus";
import { useDownloads } from "./store/useDownloads";
import { useMenuStore } from "./store/useMenu";
import { appReducer } from "./state/appReducer";
import { AppState, BooleanField, ModalKey, createInitialState } from "./state/appState";
import { AppAction, SetFieldAction } from "./state/appActions";
import { useDownloadMetadata } from "./hooks/useDownloadMetadata";
import { useDownloadEvents } from "./hooks/useDownloadEvents";
import { usePreferencePersistence } from "./hooks/usePreferencePersistence";
import { usePathValidation } from "./hooks/usePathValidation";
import { useAppBootstrap } from "./hooks/useAppBootstrap";
import { useOutsideClose } from "./hooks/useOutsideClose";
import { useEscapeClose } from "./hooks/useEscapeClose";
import { useBlockTabKey } from "./hooks/useBlockTabKey";
import { useBlockReload } from "./hooks/useBlockReload";
import { useReduceMotionClass } from "./hooks/useReduceMotionClass";
import { ipc } from "./lib/ipc";
import { useI18n } from "./hooks/useI18n";
import { buildResolutionOptions, getResolutionLabel, getResolutionShortLabel } from "./config/resolutions";
import { Decorations } from "./components/year/Decorations";
import { useOpeningTrigger } from "./components/decor/opening/useOpeningTrigger";
import { Standstill } from "./components/decor/Standstill";
import { NewYearClock } from "./components/decor/NewYearClock";
import { useDayDecor } from "./features/decor/useDayDecor";

import {
  ClipboardOrchestrator,
  useClipboardApprovalActionsOrchestrator,
  useClipboardBackgroundSyncOrchestrator,
  useClipboardFlowOrchestrator,
  useClipboardSubscriptionOrchestrator,
  useClipboardWatchLifecycleOrchestrator
} from "./features/clipboard/ClipboardOrchestrator";
import {
  DownloadOrchestrator,
  useDownloadActionsOrchestrator,
  useDownloadLifecycleOrchestrator,
  useDownloadNotificationsOrchestrator
} from "./features/downloads/DownloadOrchestrator";
import { usePathTemplate } from "./features/path/usePathTemplate";
import { useWhatsNewStore } from "./features/whatsNew/useWhatsNewStore";
import { useAppUpdateStartup } from "./features/appUpdate/useAppUpdateStartup";
import { useSmartMatch } from "./features/smartMode/useSmartMatch";
import { askModeOf, useAskFormat } from "./features/askFormat/useAskFormat";
import { useHeaderMenuActions } from "./features/menu/useHeaderMenuActions";
import { isRunning, useWhenDone } from "./features/whenDone/useWhenDone";
import { TimerButton, timerTip } from "./components/app/timer/TimerButton";
import { useWhenDoneStore } from "./features/whenDone/useWhenDoneStore";
import { WhenDoneModal } from "./components/app/WhenDoneModal";
import { useGlobalErrors } from "./features/errors/useGlobalErrors";
import { useDependencyStore } from "./features/dependencies/useDependencyStore";
import { selectActiveProfile, selectApp, useSettingsStore } from "./features/settings/useSettingsStore";
import { MotionConfig } from "framer-motion";
import type { ProfilePatch } from "./lib/ipc/types";
import type { DownloadFormat } from "./types";
import { useDependencyBootstrap } from "./features/dependencies/useDependencyBootstrap";
import { footerSummary, isQueueBusy } from "./features/dependencies/dependencyModel";
import { createIgnoredIds } from "./lib/sessionStore";
import { startFollowSync } from "./features/follow/followStore";
import { startScheduleSync, useStartScheduleStore } from "./features/startSchedule/useStartScheduleStore";

function App() {
  const { t, tRich, lang } = useI18n();

  const viewLabels: Record<string, string> = {
    grid: t("icons.gridView"),
    list: t("icons.listView"),
    cloud: t("icons.cloudView"),
    terminal: t("icons.terminalView")
  };

  const [state, dispatch] = useReducer(appReducer, undefined, createInitialState);
  const {
    items,
    logs,
    notifications,
    upsertItem,
    removeItem,
    appendLog,
    pushNotification,
    dismissNotification
  } = useDownloads();
  const {
    openMenu,
    setOpenMenu,
    getMenusWithPermissions,
    setDownloadStats,
    setLanguage,
    language
  } = useMenuStore();
  // Re-render the menu when the "New" badge on Help > What's new should appear or go.
  useWhatsNewStore(s => s.hasUnseen());
  // The footer mark follows the timer.
  const whenDone = useWhenDoneStore(s => s.choice);
  const whenDoneWhen = useWhenDoneStore(s => s.when);
  const whenDoneDeadline = useWhenDoneStore(s => s.deadlineMs);
  const whenDoneRemaining = useWhenDoneStore(s => s.remaining);
  const menus = getMenusWithPermissions();

  // The main screen shows and changes the active profile; Rust stores it.
  const profiles = useSettingsStore(s => s.view?.profiles ?? null);
  const activeProfile = useSettingsStore(selectActiveProfile);
  const reduceMotion = useSettingsStore(s => selectApp(s)?.reduceMotion ?? false);
  const decor = useDayDecor();
  const smartMode = useSettingsStore(s => selectApp(s)?.smartMode ?? false);
  const askAlways = useSettingsStore(s => selectApp(s)?.askFormatAlways ?? false);
  // "Try without downloading" is an Expert tool: the menus offer it only at that level.
  const expertLevel = useSettingsStore(s => selectApp(s)?.settingsLevel === "expert");
  const askOnce = useAskFormat(s => s.once);
  const partsAlways = useSettingsStore(s => selectApp(s)?.askPartsAlways ?? false);
  const partsOnce = useAskFormat(s => s.partsOnce);
  // Smart Mode: a rule may pick another profile for the link on screen (its chip). The bar
  // (quality, audio only, folder, subtitles, archive) shows and changes that profile; the
  // profile selector keeps showing the active one.
  const smart = useSmartMatch(state.url);
  const ruledProfile =
    smart.match && !smart.skipped ? profiles?.find(p => p.id === smart.match?.profileId) ?? null : null;
  const shownProfile = ruledProfile ?? activeProfile;
  const profileSettings = shownProfile?.settings ?? null;
  const [defaultOutput, setDefaultOutput] = useState("");
  useEffect(() => {
    ipc
      .getDefaultOutput()
      .then(dir => setDefaultOutput(dir || ""))
      .catch(() => setDefaultOutput(""));
  }, []);
  // A profile without a folder downloads into the default folder (Rust fills it in the same way).
  const outputDir = profileSettings?.outputDir || defaultOutput;
  const activeOutputDir = activeProfile?.settings.outputDir || defaultOutput;
  const quality = profileSettings?.quality ?? "";
  const audioOnly = profileSettings?.audioOnly ?? false;
  const format: DownloadFormat = audioOnly ? (profileSettings?.audioFormat ?? "mp3") : "mp4";
  const updateShownProfile = useCallback(
    (patch: ProfilePatch) => {
      if (!shownProfile) return Promise.resolve(false);
      return useSettingsStore.getState().updateProfile(shownProfile.id, patch);
    },
    [shownProfile]
  );
  const meta = useDownloadMetadata(state.url);

  // Removed cards stay removed after a reload too (the set mirrors itself to sessionStorage).
  const [ignoredSet] = useState(createIgnoredIds);
  const ignoredIds = useRef<Set<string>>(ignoredSet);
  const profileRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef<HTMLDivElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const formatRef = useRef<HTMLDivElement>(null);
  const resolutionRef = useRef<HTMLDivElement>(null);
  const pathButtonRef = useRef<HTMLButtonElement>(null);

  const setField = useCallback(<K extends keyof AppState>(field: K, value: AppState[K]) => {
    dispatch({ type: "input/setField", field, value } as SetFieldAction<K> as AppAction);
  }, [dispatch]);
  const toggleField = useCallback((field: BooleanField) => dispatch({ type: "input/toggle", field }), []);
  const openModal = useCallback((modal: ModalKey) => dispatch({ type: "modal/open", modal }), []);
  const closeModal = useCallback((modal: ModalKey) => dispatch({ type: "modal/close", modal }), []);

  useAppBootstrap(setField);
  // The follow state (wifi page, the dot on its button) loads once and follows Rust's changes.
  useEffect(() => startFollowSync(), []);
  useEffect(() => startScheduleSync(), []);
  useEffect(() => {
    if (outputDir) setField("pathInput", outputDir);
  }, [outputDir, setField]);
  useDownloadEvents(ignoredIds, { upsertItem, removeItem, pushNotification, appendLog, t });
  usePreferencePersistence(state, setField);
  const whatsNewSeenLoaded = useWhatsNewStore(s => s.seenLoaded);
  useEffect(() => {
    if (state.version && whatsNewSeenLoaded) useWhatsNewStore.getState().runStartup(state.version);
  }, [state.version, whatsNewSeenLoaded]);
  useAppUpdateStartup();
  const handlePathExistsChange = useCallback(
    (exists: boolean) => setField("pathExists", exists),
    [setField]
  );
  usePathValidation(
    state.pathInput,
    state.pathModalOpen,
    handlePathExistsChange,
    () => setField("pathTouched", true)
  );
  useOutsideClose({ profileRef, pathRef, filterMenuRef, formatRef, resolutionRef }, dispatch, setField);
  useEscapeClose(dispatch);
  useBlockTabKey();
  useBlockReload();
  useReduceMotionClass(reduceMotion);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = language === "turkish" ? "tr" : "en";
    }
  }, [language]);

  const clipboardFlow = useClipboardFlowOrchestrator({ clipboardEnabled: state.clipboardEnabled });

  useEffect(() => {
    if (!state.resolutionOpen) {
      setField("resolutionListOpen", false);
    }
  }, [state.resolutionOpen, setField]);

  const filteredProfiles = useMemo(() => {
    const options = (profiles ?? []).map(p => ({ id: p.id, name: p.name }));
    return filterProfiles(options, state.filterText);
  }, [profiles, state.filterText]);

  const displayItems = useMemo(
    () => (state.sortAscending ? items : [...items].slice().reverse()),
    [items, state.sortAscending]
  );

  useDownloadLifecycleOrchestrator({
    items,
    displayItems,
    viewMode: state.viewMode,
    terminalSelectedId: state.terminalSelectedId,
    setField,
    setDownloadStats
  });

  const heroEmpty = useMemo(() => displayItems.length === 0, [displayItems]);
  // Türük is on screen: the empty queue in the list or grid view (AppContent).
  useOpeningTrigger(heroEmpty && state.viewMode !== "cloud" && state.viewMode !== "terminal");

  const resolutionOptions = useMemo(() => buildResolutionOptions(t), [t]);
  const resolutionLabelFull = getResolutionLabel(quality, t);
  const resolutionLabelDisplay = getResolutionShortLabel(quality, t);
  const avgProgress =
    displayItems.length === 0
      ? 0
      : displayItems.reduce((sum, i) => sum + (i.percent || 0), 0) / displayItems.length;
  const { notify } = useDownloadNotificationsOrchestrator({ pushNotification });

  const setUrlWithHistory = useCallback(
    (next: string) => dispatch({ type: "input/url/setWithHistory", url: next }),
    [dispatch]
  );

  useClipboardBackgroundSyncOrchestrator({ flow: clipboardFlow, setField });

  const {
    startDownloadFromUrl,
    handleDownload,
    handleRemove,
    confirmRemove,
    cancelRemove,
    handleRestart,
    handleDryRun,
    handleRetryWithCookies,
    handleUpdateAndRetry,
    startAsked,
    startAskedParts,
    startAskedWithProfile,
    handlePickFormat,
    handleTogglePause,
    handleViewLog,
    handleRestartErrors,
    handleClearFinished,
    handleOpenLocation,
    handleCopyCommand,
    handlePlay,
    handleDeleteFile
  } = useDownloadActionsOrchestrator({
    state,
    items,
    activeProfile,
    outputDir: activeOutputDir,
    defaultOutput,
    smartMode,
    profiles: profiles ?? [],
    metaThumb: meta.thumb,
    metaDisplayTitle: meta.displayTitle,
    t,
    pushNotification,
    upsertItem,
    removeItem,
    ignoredIds,
    openModal,
    closeModal,
    notify,
    setField
  });

  useClipboardSubscriptionOrchestrator({
    flow: clipboardFlow,
    notify,
    setUrlWithHistory,
    startDownloadFromUrl,
    setField,
    t
  });
  useClipboardWatchLifecycleOrchestrator({
    flow: clipboardFlow,
    clipboardEnabled: state.clipboardEnabled
  });

  const { handleClipboardApprove, handleClipboardReject } = useClipboardApprovalActionsOrchestrator({
    flow: clipboardFlow,
    startDownloadFromUrl,
    setField
  });

  const { handleSelectDir } = usePathTemplate({
    setField,
    chooseOutputDir: async () => {
      if (!shownProfile) return null;
      const id = shownProfile.id;
      if (!(await useSettingsStore.getState().chooseOutputDir(id))) return null;
      return useSettingsStore.getState().view?.profiles.find(p => p.id === id)?.settings.outputDir ?? null;
    },
    pathExists: ipc.pathExists
  });

  useGlobalErrors({ pushNotification, t });

  const deps = useDependencyStore();
  const { install: installDependencies } = useDependencyBootstrap({
    clipboardPromptOpen: clipboardFlow.clipboardPromptOpen,
    pushNotification,
    t
  });
  const depsSummary = useMemo(() => footerSummary(deps.scan), [deps.scan]);

  const handleToggleOrder = () => {
    toggleField("sortAscending");
    closeModal("filterMenu");
    if (state.filterMenuNotify) notify(t("notification.messages.toggleOrder"));
  };

  const setResolution = (res: string) => {
    void updateShownProfile({ quality: res });
    closeModal("resolution");
    setField("resolutionListOpen", false);
  };

  const handleRedo = async () => {
    try {
      const clip = await ipc.readClipboardText();
      if (!clip) {
        notify(t("notification.messages.clipboard.empty"), "error");
        return;
      }

      const urlRegex = /https?:\/\/[^\s]+/gi;
      const links = [...clip.matchAll(urlRegex)].map(m => m[0]);
      const youtubeLinks = links.filter(u => /youtu(be\.com|\.be)/i.test(u));
      const chosen = youtubeLinks.at(-1) || links.at(-1);

      if (chosen) {
        setUrlWithHistory(chosen.trim());
        notify(youtubeLinks.length > 0 ? t("notification.messages.clipboard.pastedYT") : t("notification.messages.clipboard.pasted"));
        return;
      }

      notify(t("notification.messages.clipboard.noLink"), "error");
    } catch {
      notify(t("notification.messages.clipboard.unavailable"), "error");
    }
  };

  // Makes a profile the active one and says so in a small toast.
  const activateProfile = async (id: string, name: string) => {
    if (!(await useSettingsStore.getState().setActive(id))) return;
    dispatch({ type: "toast/add", toast: { id: Date.now(), name } });
  };

  // Rust makes the name unique (" (2)") and returns the profile it created.
  const handleCreateProfile = async () => {
    const name = state.newProfileName.trim();
    if (!name) return;
    const created = await useSettingsStore.getState().createProfile(name);
    if (!created) return;
    closeModal("config");
    setField("newProfileName", t("common.profileName"));
    await activateProfile(created.id, created.name);
  };

  const handleConfirmCopy = async () => {
    if (!state.copyModal.open) return;
    const name = copyName(state.copyModal.name, state.copyModal.source);
    const created = await useSettingsStore.getState().createProfile(name, state.copyModal.sourceId);
    if (!created) return;
    dispatch({ type: "modal/copy/reset" });
    await activateProfile(created.id, created.name);
  };

  const handleClear = () => {
    setUrlWithHistory("");
  };

  const { openLibrary, handleMenuItemSelect } = useHeaderMenuActions({
    items,
    outputDir,
    removeItem,
    ignoredIds,
    upsertItem,
    notify,
    pushNotification,
    setOpenMenu,
    setLanguage,
    handleRestartErrors,
    t
  });
  useWhenDone({ items, pushNotification, t });

  const resolutionSelectorProps = {
    quality,
    audioOnly,
    resolutionOpen: state.resolutionOpen,
    resolutionListOpen: state.resolutionListOpen,
    onToggleOpen: () => {
      if (state.resolutionOpen) {
        closeModal("resolution");
        setField("resolutionListOpen", false);
      } else {
        openModal("resolution");
      }
    },
    onToggleList: () => toggleField("resolutionListOpen"),
    // The video quality is left alone: audio-only downloads ignore it, so turning audio-only off
    // brings back the profile's chosen quality.
    onToggleAudioOnly: () => {
      if (!audioOnly) setField("resolutionListOpen", false);
      void updateShownProfile({ audioOnly: !audioOnly });
    },
    onSelect: setResolution,
    options: resolutionOptions,
    labelDisplay: audioOnly ? t("resolution.bestAudio") : resolutionLabelDisplay,
    labelFull: audioOnly ? t("resolution.bestAudio") : resolutionLabelFull,
    resolutionRef
  };

  const profileSelectorNode = (
    <ProfileSelector
      profile={activeProfile?.name ?? ""}
      filteredProfiles={filteredProfiles}
      profileOpen={state.profileOpen}
      hoverProfile={state.hoverProfile}
      menuProfile={state.menuProfile}
      filterText={state.filterText}
      profileRef={profileRef}
      onToggleOpen={() => (state.profileOpen ? closeModal("profile") : openModal("profile"))}
      onHoverProfile={val => setField("hoverProfile", val)}
      onMenuProfile={val => setField("menuProfile", val)}
      onSelectProfile={id => {
        closeModal("profile");
        const name = profiles?.find(p => p.id === id)?.name ?? "";
        void activateProfile(id, name);
      }}
      onFilterChange={val => setField("filterText", val)}
      onShowCreateConfig={prefill => {
        closeModal("profile");
        setField("newProfileName", prefill || t("common.profileName"));
        openModal("config");
      }}
      onShowCopyModal={id => {
        const source = profiles?.find(p => p.id === id)?.name ?? "";
        dispatch({ type: "modal/copy/update", payload: { open: true, source, sourceId: id, name: "" } });
        setField("copyHelpOpen", false);
      }}
      onOpenSettings={id => useSettingsStore.getState().openSettings({ profileId: id })}
    />
  );

  const scheduleGate = useStartScheduleStore(s => s.gate);
  const hasErrors = items.some(i => i.status === "error");
  const hasPaused = items.some(i => i.status === "paused" || i.paused);

  return (
    // "Reduce motion" turns every framer-motion animation off; otherwise the system setting decides.
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
    <div className="h-screen bg-[var(--bg-deep)] text-[var(--text-primary)] flex flex-col overflow-x-clip">

      <Decorations hideSnowman={state.profileOpen} />
      <Standstill />
      <NewYearClock />
      <Header
        menus={menus}
        openMenu={openMenu}
        onToggleMenu={menu => setOpenMenu(openMenu === menu ? null : menu)}
        onCloseMenus={() => setOpenMenu(null)}
        onOpenLibrary={openLibrary}
        onOpenSettings={() => useSettingsStore.getState().openSettings()}
        onSelectMenuItem={handleMenuItemSelect}
        line={decor ? decor.line : { colors: null, flowing: !reduceMotion, thick: false }}
        timer={<TimerButton queueRunning={isRunning(items, scheduleGate)} reduceMotion={reduceMotion} />}
      />

      <AppControls
        viewMode={state.viewMode}
        viewHover={state.viewHover}
        heroEmpty={heroEmpty}
        url={state.url}
        clipboardEnabled={state.clipboardEnabled}
        filterMenuOpen={state.filterMenuOpen}
        outputDir={outputDir}
        pathInput={state.pathInput}
        pathTouched={state.pathTouched}
        pathExists={state.pathExists}
        naming={profileSettings ?? null}
        namingProfileId={shownProfile?.id ?? null}
        onNamingChange={patch => void updateShownProfile(patch)}
        showPathTooltip={state.showPathTooltip}
        pathModalOpen={state.pathModalOpen}
        viewLabels={viewLabels}
        t={t}
        resolutionSelectorProps={resolutionSelectorProps}
        urlSmartProps={{
          smartMode,
          onToggleSmart: () => void useSettingsStore.getState().updateApp({ smartMode: !smartMode }),
          chip: ruledProfile || (smart.match && smart.skipped)
            ? { name: smart.match?.profileName ?? "", skipped: smart.skipped, onToggle: smart.toggleSkip }
            : null,
          subsOn: profileSettings?.writeSubs ?? false,
          onToggleSubs: () => void updateShownProfile({ writeSubs: !(profileSettings?.writeSubs ?? false) }),
          archiveOn: profileSettings?.useArchive ?? false,
          onToggleArchive: () => void updateShownProfile({ useArchive: !(profileSettings?.useArchive ?? false) }),
          // Rust keeps "on" only with a browser chosen, so the flag alone is the state.
          cookiesOn: profileSettings?.cookiesFromBrowser ?? false,
          cookiesBrowser: profileSettings?.cookiesBrowser ?? "none",
          onToggleCookies: () =>
            void updateShownProfile({ cookiesFromBrowser: !(profileSettings?.cookiesFromBrowser ?? false) }),
          onPickCookieBrowser: browser => void updateShownProfile({ cookiesBrowser: browser, cookiesFromBrowser: true }),
          profileName: shownProfile?.name ?? "",
          askMode: askModeOf(askAlways, askOnce),
          onAskPress: shift => useAskFormat.getState().press(shift),
          partsMode: askModeOf(partsAlways, partsOnce),
          onPartsPress: shift => useAskFormat.getState().pressParts(shift)
        }}
        filterMenuRef={filterMenuRef}
        pathButtonRef={pathButtonRef}
        pathRef={pathRef}
        onToggleClipboard={() => toggleField("clipboardEnabled")}
        onUrlChange={val => setField("url", val)}
        onSubmit={() => handleDownload({ skipRule: smart.skipped, shownProfileId: shownProfile?.id })}
        onRedo={handleRedo}
        onClear={handleClear}
        onSetViewMode={mode => setField("viewMode", mode)}
        onSetViewHover={mode => setField("viewHover", mode)}
        onToggleFilterMenu={() => (state.filterMenuOpen ? closeModal("filterMenu") : openModal("filterMenu"))}
        onToggleOrder={handleToggleOrder}
        onRestartErrors={handleRestartErrors}
        onClearFinished={handleClearFinished}
        onTogglePathTooltip={open => setField("showPathTooltip", open)}
        onTogglePathModal={() => (state.pathModalOpen ? closeModal("path") : openModal("path"))}
        onClosePathModal={() => closeModal("path")}
        onBrowsePath={handleSelectDir}
        onPrimePath={() => {
          setField("pathInput", outputDir ?? "");
          setField("pathTouched", true);
        }}
      />

      <DownloadOrchestrator />
      <ClipboardOrchestrator />

      <AppContent
        viewMode={state.viewMode}
        heroEmpty={heroEmpty}
        displayItems={displayItems}
        terminalSelectedId={state.terminalSelectedId}
        format={format}
        quality={quality}
        outputDir={outputDir}
        logs={logs}
        version={state.version}
        t={t}
        notify={notify}
        onSelectTerminalId={id => setField("terminalSelectedId", id)}
        onCancel={handleRemove}
        onRestart={handleRestart}
        onRetryWithCookies={(item, browser) => void handleRetryWithCookies(item, browser)}
        onPickFormat={handlePickFormat}
        onUpdateAndRetry={handleUpdateAndRetry}
        onTogglePause={handleTogglePause}
        onViewLog={handleViewLog}
        onCopyCommand={handleCopyCommand}
        onDryRun={expertLevel ? item => void handleDryRun(item) : undefined}
        onOpenLocation={handleOpenLocation}
        onDeleteFile={handleDeleteFile}
        onPlay={handlePlay}
      />

      <div className="w-full border-b border-[var(--line)]" />

      <FooterStatus
        itemsCount={items.length}
        avgProgress={avgProgress}
        hasError={hasErrors}
        hasPaused={hasPaused}
        summary={depsSummary}
        tools={deps.scan?.tools ?? []}
        onOpenDependencies={deps.openDialog}
        profileSelector={profileSelectorNode}
        whenDone={
          whenDone === "none"
            ? null
            : { action: whenDone, title: timerTip({ choice: whenDone, when: whenDoneWhen, deadlineMs: whenDoneDeadline }, lang, t) }
        }
      />

      <AppModals
        formatPicker={{
          profiles: profiles ?? [],
          activeProfile,
          onPick: (req, choice) => void startAsked(req, choice),
          onWithProfile: (req, playlist) => void startAskedWithProfile(req, playlist),
          onPartsDone: (req, sections, answer) => void startAskedParts(req, sections, answer)
        }}
        profileToasts={state.profileToasts}
        t={t}
        tRich={tRich}
        onDismissProfileToast={id => dispatch({ type: "toast/remove", id })}
        confirmId={state.confirmId}
        onConfirmRemove={confirmRemove}
        onCancelRemove={cancelRemove}
        copyModal={state.copyModal}
        copyHelpOpen={state.copyHelpOpen}
        copyInputFocused={state.copyInputFocused}
        onCloseCopyModal={() => dispatch({ type: "modal/copy/reset" })}
        onChangeCopyName={val => dispatch({ type: "modal/copy/update", payload: { name: val } })}
        onToggleCopyHelp={() => toggleField("copyHelpOpen")}
        onCopyFocus={() => setField("copyInputFocused", true)}
        onCopyBlur={() => setField("copyInputFocused", false)}
        onConfirmCopy={handleConfirmCopy}
        clipboardPromptOpen={clipboardFlow.clipboardPromptOpen}
        onClipboardReject={handleClipboardReject}
        onClipboardApprove={handleClipboardApprove}
        dependencyModal={{
          // Waits behind the clipboard prompt when both are due at once.
          open: deps.dialogOpen && !clipboardFlow.clipboardPromptOpen,
          scan: deps.scan,
          sizes: deps.sizes,
          guideOpen: deps.guideOpen,
          installing: deps.installing,
          progress: deps.progress,
          results: deps.results,
          installError: deps.installError,
          queueBusy: isQueueBusy(items.map(i => i.status)),
          onNotNow: deps.notNow,
          onClose: deps.closeDialog,
          onCancel: deps.cancel,
          onToggleGuide: deps.toggleGuide,
          onInstall: () => void installDependencies()
        }}
        configModalOpen={state.configModalOpen}
        newProfileName={state.newProfileName}
        newConfigFocused={state.newConfigFocused}
        onCloseConfigModal={() => closeModal("config")}
        onChangeNewProfileName={val => setField("newProfileName", val)}
        onConfigFocus={() => setField("newConfigFocused", true)}
        onConfigBlur={() => setField("newConfigFocused", false)}
        onCreateProfile={handleCreateProfile}
        notifications={notifications}
        onDismissNotification={dismissNotification}
        clipboardEnabled={state.clipboardEnabled}
        onToggleClipboard={() => toggleField("clipboardEnabled")}
      />
      {whenDone !== "none" && (
        <WhenDoneModal
          action={whenDone}
          remaining={whenDoneRemaining}
          onNow={() => useWhenDoneStore.getState().doNow()}
          onCancel={() => useWhenDoneStore.getState().userCancel()}
        />
      )}
    </div>
    </MotionConfig>
  );
}

export default App;
