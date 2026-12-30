import { ReactNode } from "react";

interface MenuItemProps {
  icon: ReactNode;
  label: string;
  danger?: boolean;
  onClick?: () => void;
  className?: string;
}

export function MenuItem({
  icon,
  label,
  danger,
  onClick,
  className = ""
}: MenuItemProps) {
  return (
    <button
      onClick={onClick}
      className={`
        w-full
        px-3 py-2
        text-left text-xs
        flex items-center gap-2
        rounded-lg
        transition-colors
        hover:bg-white/5
        ${danger ? "text-[var(--err-text)]" : "text-gray-200"}
        ${className}
      `}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
