import { ReactNode, Ref } from "react";

export function IconButton({
  icon,
  label,
  onClick,
  active,
  disabled,
  onContextMenu,
  buttonRef,
  pressed,
  menu,
  hint
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  buttonRef?: Ref<HTMLButtonElement>;
  /** An on/off switch: announced as pressed or not. */
  pressed?: boolean;
  /** The button also opens a menu: whether it is open now. */
  menu?: { expanded: boolean };
  /** Read out after the name: how to reach what a click does not. */
  hint?: string;
}) {
  return (
    <button
      ref={buttonRef}
      onClick={onClick}
      onContextMenu={onContextMenu}
      disabled={disabled}
      title={label}
      aria-pressed={pressed}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={menu?.expanded}
      aria-description={hint}
      className={`h-8 w-8 rounded-md flex items-center justify-center transition ${
        disabled
          ? "text-[var(--text-faint)] cursor-not-allowed opacity-50"
          : active
          ? "text-[var(--accent)]"
          : "text-[var(--text-menu)]"
      }`}
    >
      {icon}
    </button>
  );
}
