import { create } from "zustand";
import { MENUS, MenuConfig, MenuKey } from "../config/menus";
import { ipc } from "../lib/ipc";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { useWhatsNewStore } from "../features/whatsNew/useWhatsNewStore";
import { useSettingsStore } from "../features/settings/useSettingsStore";

type MenuItemView = {
  id: string;
  labelKey: string;
  label: string;
  icon?: string;
  type?: "checkbox";
  checked?: boolean;
  onToggle?: () => void | Promise<void>;
  checkedStateKey?: string;
  separator?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  devOnly?: boolean;
  requiresAnyDownload?: boolean;
  requiresErrorDownload?: boolean;
  requiresActiveDownload?: boolean;
  requiresPausedDownload?: boolean;
  selected?: boolean;
  /** i18n key of a small pill beside the label (e.g. "New"). */
  badgeKey?: string;
};

type MenuView = {
  key: MenuKey;
  label: string;
  labelKey?: string;
  items: MenuItemView[];
  width?: number;
};

export type ClipboardDecision = "allow" | "deny";

type MenuState = {
  openMenu: MenuKey | null;

  // download stats
  activeDownloads: number;
  pausedDownloads: number;
  errorDownloads: number;
  totalDownloads: number;

  // permission
  devMode: boolean;

  autoClearCompleted: boolean;
  /** Remembered answer to the clipboard approval prompt; null = ask again. */
  clipboardDecision: ClipboardDecision | null;
  /** Sets the in-memory value from the store at startup (no write). */
  loadClipboardDecision: (decision: ClipboardDecision | null) => void;
  /** Sets and persists the decision; null resets it so the prompt is shown again. */
  setClipboardDecision: (decision: ClipboardDecision | null) => void;
  language: "english" | "turkish";
  setLanguage: (lang: "english" | "turkish") => void;

  menus: MenuConfig[];
  setOpenMenu: (menu: MenuKey | null) => void;
  setDownloadStats: (active: number, paused: number, errorCount: number, total: number) => void;
  setDevMode: (dev: boolean) => void;
  setAutoClearCompleted: (value: boolean) => void;
  toggleAutoClearCompleted: () => void;
  /** "Start with Windows": mirrors the HKCU Run value, which is the source of truth. */
  autoStart: boolean;
  loadAutoStart: (value: boolean) => void;
  toggleAutoStart: () => Promise<void>;
  getMenusWithPermissions: () => MenuView[];
};

const computeMenus = (state: MenuState): MenuView[] => {
  const { activeDownloads, pausedDownloads, errorDownloads, totalDownloads, devMode, menus, autoClearCompleted } =
    state;
  const checkboxes = {
    autoClearCompleted: { checked: autoClearCompleted, toggle: state.toggleAutoClearCompleted },
    autoStart: { checked: state.autoStart, toggle: state.toggleAutoStart }
  };
  return menus.map(menu => ({
    key: menu.key,
    label: menu.labelKey,
    labelKey: menu.labelKey,
    width: menu.width,
    items: menu.items.map(item => {
      const label = item.labelKey || item.label || item.id;
      const disabled =
        (item.requiresAnyDownload && totalDownloads === 0) ||
        (item.requiresActiveDownload && activeDownloads === 0) ||
        (item.requiresPausedDownload && pausedDownloads === 0) ||
        (item.requiresErrorDownload && errorDownloads === 0) ||
        (item.requiresClipboardDecision && state.clipboardDecision === null) ||
        // Read at render time: App subscribes to the dependency store, so a reset re-renders the menu.
        (item.requiresDependencyDismissal && useDependencyStore.getState().dismissed.length === 0) ||
        (item.devOnly && !devMode) ||
        item.notImplemented;
      const isSelected = menu.key === "language" && item.id === state.language;

      const hidden = item.devOnly && !devMode;
      return {
        id: item.id,
        label,
        labelKey: item.labelKey!,
        icon: item.icon,
        selected: isSelected,
        type: item.type,
        checked: item.type === "checkbox" && item.checkedStateKey ? checkboxes[item.checkedStateKey].checked : undefined,
        checkedStateKey: item.checkedStateKey,
        onToggle: item.type === "checkbox" && item.checkedStateKey ? checkboxes[item.checkedStateKey].toggle : undefined,
        separator: item.separator,
        disabled,
        hidden,
        devOnly: item.devOnly,
        // Read at render time: App subscribes to hasUnseen, so seeing the notes re-renders the menu.
        badgeKey:
          item.badge === "whatsNew" && useWhatsNewStore.getState().hasUnseen() ? "menu.badge.new" : undefined,
      };
    }).filter(item => !item.hidden)
  }));
};

export const useMenuStore = create<MenuState>((set, get) => ({
  openMenu: null,
  activeDownloads: 0,
  pausedDownloads: 0,
  errorDownloads: 0,
  totalDownloads: 0,
  devMode: Boolean(import.meta.env?.DEV),
  autoClearCompleted: false,
  clipboardDecision: null,
  loadClipboardDecision: decision => set({ clipboardDecision: decision }),
  setClipboardDecision: decision => {
    set({ clipboardDecision: decision });
    ipc.setStoredPreferences({ clipboardDecision: decision }).catch(() => {
      /* ignore persistence errors */
    });
  },
  language: "english",
  // Language and "clear finished" are app settings: the settings store saves them and, once Rust
  // has accepted the value, copies it here (a refused write leaves the menu as it was).
  setLanguage: lang => {
    void useSettingsStore.getState().updateApp({ language: lang });
  },
  menus: MENUS,
  setOpenMenu: menu => set({ openMenu: menu }),
  setDownloadStats: (active, paused, errorCount, total) =>
    set({ activeDownloads: active, pausedDownloads: paused, errorDownloads: errorCount, totalDownloads: total }),
  setDevMode: dev => set({ devMode: dev }),
  setAutoClearCompleted: value => {
    void useSettingsStore.getState().updateApp({ autoClearCompleted: value });
  },
  toggleAutoClearCompleted: () => get().setAutoClearCompleted(!get().autoClearCompleted),
  autoStart: false,
  loadAutoStart: value => set({ autoStart: value }),
  toggleAutoStart: async () => {
    try {
      const actual = await ipc.setAutoStart({ value: !get().autoStart });
      set({ autoStart: Boolean(actual) });
    } catch {
      /* registry write failed: keep showing the real (unchanged) state */
    }
  },
  getMenusWithPermissions: () => computeMenus(get())
}));

export type { MenuView, MenuItemView };
