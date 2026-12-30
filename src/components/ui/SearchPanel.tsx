import { useEffect, useLayoutEffect, useRef } from "react";
import { motion } from "framer-motion";
import { Popover } from "./Popover";

interface Props {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  onClose: () => void;
  title?: string;
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  accentClassName?: string;
  endIcon?: React.ReactNode;
  onEndIconClick?: () => void;
  endIconClassName?: string;
  focusedClassName?: string;
  offset?: number;
  gap?: number;
  matchWidth?: boolean;
  placement?: "bottom-start" | "bottom-end" | "top-start" | "top-end";
}
export function SearchPanel({
  open,
  anchorRef,
  onClose,
  // title = "Search",
  title,
  value,
  onChange,
  // placeholder = "Search...",
  placeholder,
  accentClassName = "border-[var(--accent-bright)] ring-[rgb(var(--accent-bright-rgb)/0.4)]",
  endIcon,
  onEndIconClick,
  endIconClassName = "text-[var(--accent-bright)]",
  focusedClassName = "focus-within:border-[var(--accent-bright)] focus-within:ring-2 focus-within:ring-[rgb(var(--accent-bright-rgb)/0.4)]",
  offset = 10,
  gap = 0,
  matchWidth = false,
  placement = "bottom-end"
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const lastAnchor = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (open && anchorRef.current) {
      lastAnchor.current = anchorRef.current;
    }
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(t);
  }, [open]);

  const resolvedAnchor = anchorRef.current || lastAnchor.current;
  if (open && !resolvedAnchor) return null;

  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={{ current: resolvedAnchor as HTMLElement }}
      placement={placement}
      offset={offset}
      gap={gap}
      matchWidth={matchWidth}
      arrowColor="var(--bg-deep)"
    >
      <motion.div
        className="w-[22rem] bg-[rgb(var(--bg-deep-rgb)/0.9)] backdrop-blur-md shadow-xl rounded-xl px-5 py-4 border border-[var(--line-soft)]"
        initial={{ opacity: 0, y: -6, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.97 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
      >
        <div className="text-center text-gray-300 text-sm font-medium mb-3 select-none">{title}</div>
        <div
          className={`flex items-center gap-2 rounded-md px-3 py-2 bg-[rgb(var(--bg-deep-rgb)/0.6)] backdrop-blur shadow-lg transition-all duration-200 border ${accentClassName} ${focusedClassName}`}
        >
          <input
            ref={inputRef}
            value={value}
            onChange={e => onChange(e.target.value)}
            placeholder={placeholder}
            className="flex-1 bg-transparent outline-none text-gray-100 text-sm placeholder-gray-500"
          />
          {endIcon && (
            <button
              type="button"
              onClick={onEndIconClick}
              className={`cursor-pointer ${endIconClassName}`}
            >
              {endIcon}
            </button>
          )}
        </div>
      </motion.div>
    </Popover>
  );
}
