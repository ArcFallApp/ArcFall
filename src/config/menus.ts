export type MenuKey = "file" | "downloads" | "language" | "tools" | "clipboard" | "help";

export type MenuItemConfig = {
  id: string;
  label?: string;
  labelKey?: string;
  icon?: string;
  type?: "checkbox";
  checkedStateKey?: "autoClearCompleted" | "autoStart";
  devOnly?: boolean;
  requiresActiveDownload?: boolean;
  requiresPausedDownload?: boolean;
  requiresErrorDownload?: boolean;
  requiresAnyDownload?: boolean;
  /** Enabled only while a clipboard approval decision is remembered. */
  requiresClipboardDecision?: boolean;
  /** Enabled only while some dependency problem has been dismissed with "Şimdi değil". */
  requiresDependencyDismissal?: boolean;
  notImplemented?: boolean;
  separator?: boolean;
  /** Shows a "New" pill beside the label while the current release notes are unseen. */
  badge?: "whatsNew";
};

export type MenuConfig = {
  key: MenuKey;
  labelKey: string;
  items: MenuItemConfig[];
  width?: number;
};

export const MENUS: MenuConfig[] = [
  {
    key: "file",
    labelKey: "menu.file",
    width: 180,
    items: [
      { id: "minimize-to-tray", labelKey: "menu.file.minimize", icon: "minimize" },
      { id: "file-divider-minimize", separator: true },
      { id: "import-txt", labelKey: "menu.file.importUrls", icon: "import-url", notImplemented: true },
      { id: "file-divider-import", separator: true },
      { id: "exit", labelKey: "menu.file.exit", icon: "log-out" }
    ]
  },
  {
    key: "downloads",
    labelKey: "menu.downloads",
    width: 300,
    items: [
      { id: "pause-all-downloads", labelKey: "menu.downloads.pauseAll", icon: "pause-all-downloads", requiresAnyDownload: true },
      { id: "resume-all-downloads", labelKey: "menu.downloads.resumeAll", icon: "resume-all-downloads", requiresPausedDownload: true },
      { id: "restart-all-failed-downloads", labelKey: "menu.downloads.restartFailed", icon: "restart-all-failed-downloads", requiresErrorDownload: true },
      { separator: true, id: "divider-1" },
      { id: "clear-all-downloads", labelKey: "menu.downloads.clearAll", icon: "clear-all-downloads", requiresAnyDownload: true },
      { id: "cancel-all-downloads", labelKey: "menu.downloads.cancelAll", icon: "cancel-all-downloads", requiresAnyDownload: true },
      { separator: true, id: "divider-2" },
      {
        id: "auto-clear-completed",
        labelKey: "menu.downloads.autoClear",
        type: "checkbox",
        checkedStateKey: "autoClearCompleted"
      }
    ]
  },
  {
    key: "language",
    labelKey: "menu.language",
    items: [
      { id: "english", labelKey: "menu.language.english", icon: "globe" },
      { id: "turkish", labelKey: "menu.language.turkish", icon: "globe" }
    ]
  },
  {
    key: "clipboard",
    labelKey: "menu.clipboard",
    width: 260,
    items: [
      { id: "clipboard-view-history", labelKey: "menu.clipboard.viewHistory", icon: "view-clipboard-history", notImplemented: true },
      { id: "clipboard-divider-decision", separator: true },
      { id: "reset-clipboard-decision", labelKey: "menu.clipboard.resetDecision", icon: "rotate-ccw", requiresClipboardDecision: true }
    ]
  },
  {
    key: "tools",
    labelKey: "menu.tools",
    width: 280,
    items: [
      { id: "settings", labelKey: "menu.tools.settings", icon: "settings" },
      { id: "dependencies", labelKey: "menu.tools.dependencies", icon: "wrench" },
      { id: "open-app-folder", labelKey: "menu.tools.openAppFolder", icon: "folder" },
      { id: "reset-dependency-decision", labelKey: "menu.tools.resetDependencyDecision", icon: "rotate-ccw", requiresDependencyDismissal: true },
      { separator: true, id: "divider-tools" },
      { id: "import-profile", labelKey: "menu.file.importProfile", icon: "import-profile" },
      { id: "export-profile", labelKey: "menu.file.exportProfile", icon: "export-profile" },
      { separator: true, id: "divider-dev" },
      { id: "dev-tools", labelKey: "menu.tools.devtools", icon: "bug", devOnly: true, notImplemented: true }
    ]
  },
  {
    key: "help",
    labelKey: "menu.help",
    width: 200,
    items: [
      { id: "whats-new", labelKey: "menu.help.whatsNew", icon: "sparkles", badge: "whatsNew" },
      { id: "check-updates", labelKey: "menu.help.checkUpdates", icon: "refresh-cw" },
      { id: "about", labelKey: "menu.help.about", icon: "info" },
      { id: "help-divider-project", separator: true },
      { id: "project-page", labelKey: "menu.help.projectPage", icon: "external-link", notImplemented: true }
    ]
  }
]