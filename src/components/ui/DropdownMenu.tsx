import { ReactNode, useMemo } from "react";
import { motion } from "framer-motion";
import { Popover } from "./Popover";

export interface DropdownItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  active?: boolean;
}

interface Props {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  onClose: () => void;
  items: DropdownItem[];
  width?: number;
  offset?: number;
  gap?: number;
  matchWidth?: boolean;
  placement?: "bottom-start" | "bottom-end" | "top-start" | "top-end";
}

export function DropdownMenu({
  open,
  anchorRef,
  onClose,
  items,
  width = 180,
  offset = 6,
  gap = 0,
  matchWidth = false,
  placement = "bottom-end"
}: Props) {
  const rendered = useMemo(
    () =>
      items.map(item => (
        <button
          key={item.key}
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return;
            item.onSelect();
            onClose();
          }}
          className={`relative w-full flex items-center gap-3 pl-4 pr-3 py-2 text-sm text-left transition ${
            item.disabled ? "text-gray-500 cursor-not-allowed" : "text-gray-200 hover:bg-white/5"
          } ${item.danger ? "text-danger" : ""} ${item.active ? "log-selected-bg font-semibold" : ""}`}
        >
          {item.active && (
            <span className="absolute left-0 top-0 h-full w-[3px] bg-gradient-to-b from-[var(--accent-2)] to-[var(--accent)] rounded-r-md" />
          )}
          {item.icon && <span className="text-white">{item.icon}</span>}
          <span className="truncate">{item.label}</span>
        </button>
      )),
    [items, onClose]
  );

  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      placement={placement}
      offset={offset}
      gap={gap}
      matchWidth={matchWidth}
      contentClassName=""
      className=""
    >
      <motion.div
        className="bg-[var(--bg-card)] border border-[var(--line)] rounded-md shadow-lg w-full py-2"
        style={{ width }}
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ duration: 0.12 }}
      >
        {rendered}
      </motion.div>
    </Popover>
  );
}
