// Small shared controls: the accent check box and the two button styles.
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Check({
  checked,
  onChange,
  disabled,
  children,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
  /** Greyed text after the label (e.g. "yt-dlp, Deno, ffmpeg"). */
  hint?: ReactNode;
}) {
  return (
    <label
      className={`my-1.5 flex items-center gap-2.5 text-[13px] ${
        disabled ? "cursor-default text-gray-500" : "cursor-pointer text-gray-300"
      }`}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden
        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[11px] text-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent)] ${
          checked ? (disabled ? "bg-[var(--line-strong)]" : "bg-[var(--accent-fill)]") : "border-[1.5px] border-[var(--line-strong)]"
        }`}
      >
        {checked ? "✓" : ""}
      </span>
      <span>{children}</span>
      {hint && <span className="ml-1 text-[12.5px] text-gray-500">{hint}</span>}
    </label>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "grey"; big?: boolean };

export function PrimaryButton({ tone = "primary", big, className = "", ...rest }: ButtonProps) {
  const color =
    tone === "grey"
      ? "bg-[var(--line-strong)] hover:bg-[var(--bg-strong)]"
      : "bg-[var(--accent-fill)] shadow-[0_6px_22px_rgb(var(--accent-rgb)/.35)] hover:bg-[var(--accent-fill-hover)]";
  return (
    <button
      type="button"
      className={`rounded-[10px] font-semibold text-white transition-colors disabled:cursor-default disabled:opacity-50 ${color} ${
        big ? "px-10 py-3 text-[15px]" : "px-6 py-2.5 text-[14px]"
      } ${className}`}
      {...rest}
    />
  );
}

export function GhostButton({ className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`rounded-[10px] border border-[var(--line)] px-5 py-2.5 text-[13px] text-gray-300 transition-colors hover:border-[var(--bg-strong)] hover:text-white disabled:cursor-default disabled:opacity-50 ${className}`}
      {...rest}
    />
  );
}

export function LinkButton({ className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`text-[12.5px] text-[var(--accent)] hover:underline disabled:cursor-default disabled:text-gray-600 disabled:no-underline ${className}`}
      {...rest}
    />
  );
}
