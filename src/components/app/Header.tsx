import { useEffect, useRef, type ReactNode } from "react";
import {
  Globe,
  Wrench,
  Sparkles,
  Save,
  LogOut,
  List,
  Play,
  CheckCircle,
  Bug,
  Minus,
  Square,
  FileUp,
  FileDown,
  Pause,
  Check,
  Trash2,
  RefreshCcw,
  RefreshCw,
  XCircle,
  Clipboard,
  RotateCcw,
  FileScan,
  Folder,
  FolderOpen,
  Settings,
  Info,
  ExternalLink
} from "lucide-react";
import { ArcFallGlyph } from "../brand/ArcFallLoader";
import { AnimatePresence, motion } from "framer-motion";
import { WindowControls } from "../WindowControls";
import type { MenuView } from "../../store/useMenu";
import type { MenuKey } from "../../config/menus";
import { useI18n } from "../../hooks/useI18n";

interface Props {
  menus: MenuView[];
  openMenu: MenuKey | null;
  onToggleMenu: (menu: MenuKey) => void;
  onCloseMenus: () => void;
  onOpenLibrary: () => void;
  onOpenSettings: () => void;
  onSelectMenuItem: (id: string) => void;
  /** The line under the bar: today's colours (null = the default line), whether it flows
   * (still under reduced motion and on days of remembrance) and whether it is a special day's 2px. */
  line: { colors: string[] | null; flowing: boolean; thick: boolean };
  /** The timer's stopwatch, between the folder and the settings. */
  timer: ReactNode;
}

export function Header({
  menus,
  openMenu,
  onToggleMenu,
  onCloseMenus,
  onOpenLibrary,
  onOpenSettings,
  onSelectMenuItem,
  line,
  timer
}: Props) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!menuRef.current) return;
      const insideMenu = target && menuRef.current.contains(target);
      if (!insideMenu && openMenu) {
        onCloseMenus();
      }
    };
    document.addEventListener("mousedown", handleClickOutside, true);
    return () => document.removeEventListener("mousedown", handleClickOutside, true);
  }, [onCloseMenus, openMenu]);

  return (
    <header ref={rootRef} className="sticky top-0 z-[200] h-11 px-4 flex items-center justify-between bg-[rgb(var(--bg-deep-rgb)/0.9)] backdrop-blur drag">
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px]">
        <div
          data-flowing={line.flowing}
          className={`w-full ${line.thick ? "h-[2px]" : "h-[1px]"} bg-[length:200%_200%] ${line.flowing ? "animate-gradient" : ""}`}
          style={{ backgroundImage: line.colors ? `linear-gradient(90deg, ${line.colors.join(", ")})` : "var(--grad-top)" }}
        />
      </div>

      <div ref={menuRef} className="menu-area flex items-center gap-5 text-sm text-[var(--text-menu)] no-drag relative">
        <span className="h-5 w-5 flex items-center justify-center">
          <ArcFallGlyph size={18} label="ArcFall" className="text-[var(--text-strong)]" />
        </span>

        {menus.map(menu => (
          <DropdownButton
            key={menu.key}
            label={t(menu.labelKey || menu.label)}
            open={openMenu === menu.key}
            onClick={() => onToggleMenu(menu.key)}
            items={menu.items}
            width={menu.width}
            onSelectItem={onSelectMenuItem}
          />
        ))}
      </div>

      <div className="flex items-center gap-2 no-drag">
        <IconButton label={t("header.openLibrary")} onClick={onOpenLibrary}>
          <FolderOpen size={17} />
        </IconButton>
        {timer}
        <IconButton label={t("header.openSettings")} onClick={onOpenSettings}>
          <Settings size={17} />
        </IconButton>

        <span className="ml-1">
          <WindowControls />
        </span>
      </div>
    </header>
  );
}

function DropdownButton({
  label,
  open,
  onClick,
  items,
  width,
  onSelectItem
}: {
  label: string;
  open: boolean;
  onClick: () => void;
  items: {
    id: string;
    label: string;
    labelKey?: string;
    badgeKey?: string;
    separator?: boolean;
    disabled?: boolean;
    icon?: string;
    type?: "checkbox";
    checked?: boolean;
    onToggle?: () => void;
    selected?: boolean;
  }[];
  width?: number;
  onSelectItem: (id: string) => void;
}) {
  const ICON_MAP: Record<string, JSX.Element> = {
    //file
    "minimize": <Minus size={14} />,
    "import-url": <FileScan size={14} />,
    "log-out": <LogOut size={14} />,

    //downloads
    "pause-all-downloads": <Pause size={14} />,
    "resume-all-downloads": <Play size={14} />,
    "restart-all-failed-downloads": <RefreshCcw size={14} />,
    "clear-all-downloads": <Trash2 size={14} />,
    "cancel-all-downloads": <XCircle size={14} />,

    // tools
    settings: <Settings size={14} />,
    info: <Info size={14} />,
    "external-link": <ExternalLink size={14} />,
    folder: <Folder size={14} />,
    "import-profile": <FileDown size={14} />,
    "export-profile": <FileUp size={14} />,

    // language
    "globe": <Globe size={14} />,
    wrench: <Wrench size={14} />,
    save: <Save size={14} />,
    list: <List size={14} />,
    play: <Play size={14} />,
    "check-circle": <CheckCircle size={14} />,
    bug: <Bug size={14} />,

    // clipboard
    "view-clipboard-history": <Clipboard size={14} />,
    "rotate-ccw": <RotateCcw size={14} />,

    // help
    sparkles: <Sparkles size={14} />,
    "refresh-cw": <RefreshCw size={14} />
  };

  const { t } = useI18n();
 
  return (
    <div className="relative flex justify-start no-drag">
      <button onClick={onClick} className="hover:text-white px-1 transition">
        {label}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.14 }}
            className="absolute top-full left-0 mt-2 ml-[-4px] bg-[var(--bg-field)] border border-[var(--line-soft)] rounded-md shadow-lg p-1 z-[200]"
            style={{ minWidth: width }}
          >
            <div className="absolute -top-2 left-3 w-0 h-0 border-l-6 border-l-transparent border-r-6 border-r-transparent border-b-6 border-b-[var(--bg-field)]" />

            {items.map(item => {
              if (item.separator) {
                return <div key={item.id} className="border-t border-[var(--line-strong)] my-1" />;
              }
              const itemIcon = item.icon ? ICON_MAP[item.icon] : null;
              return (
                <button
                  key={item.id}
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.type === "checkbox") {
                      item.onToggle?.();
                    } else {
                      onSelectItem(item.id);
                    }
                  }}
                  // className="w-full flex items-center px-2.5 gap-2 py-1.5 text-sm text-gray-200 hover:bg-[var(--bg-raised)] rounded"
                  className={`w-full flex items-center px-2.5 gap-2 py-1.5 text-sm text-gray-200 rounded ${item.disabled ? "cursor-not-allowed" : "hover:bg-[var(--bg-raised)] "}`}
                >
                  {/* LEFT MARKER / ICON SLOT */}
                  <div className="w-5 flex items-center justify-center text-gray-400">
                    {item.type === "checkbox"
                      ? item.checked
                        ? <Check size={18} className="text-[var(--accent)]" />
                        : <Square size={18} className="text-[var(--text-muted)]" />
                      : itemIcon}
                  </div>

                  {/* LABEL */}
                  <span
                    className={`whitespace-nowrap text-left transition-colors ${item.disabled ? "opacity-40 cursor-not-allowed" : ""} ${item.selected ? "text-[var(--accent)] drop-shadow-[0_0_6px_rgb(var(--accent-rgb)/0.4)]" : "text-gray-200"}`}
                  >
                    {item.labelKey ? t(item.labelKey, item.label) : item.label}
                  </span>
                  {item.badgeKey && (
                    <span className="ml-auto text-[11px] font-semibold text-white bg-[var(--accent-fill)] rounded-full px-2">
                      {t(item.badgeKey)}
                    </span>
                  )}

                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Bare icon button: no background until hovered, so the bar stays quiet. */
function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="h-8 w-8 rounded-md flex items-center justify-center text-[var(--text-icon)] hover:text-white hover:bg-white/5 transition"
    >
      {children}
    </button>
  );
}
