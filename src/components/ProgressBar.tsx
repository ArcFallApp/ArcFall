import { motion } from "framer-motion";
import type { ReactNode } from "react";

interface Props {
  value?: number;
  color?: string;
  wave?: boolean;
  backgroundColor?: string;
  /** Laid over the track, clipped by it (a finished card's glint). */
  children?: ReactNode;
}

export function ProgressBar({
  value = 0,
  color = "var(--accent)",
  wave = false,
  backgroundColor = "var(--bg-card)",
  children
}: Props) {
  return (
    <div
      className={`${children ? "relative " : ""}w-full h-2 rounded-full overflow-hidden${
        wave ? " wave-bar" : ""
      }`}
      style={{ backgroundColor }}
    >
      <motion.div
        className="h-full"
        style={{ backgroundColor: color }}
        // Eski tasarım (gradyan): background: `linear-gradient(90deg, ${color}, ${color})`
        initial={{ width: 0 }}
        animate={{ width: `${value}%` }}
        transition={{ type: "spring", stiffness: 140, damping: 18 }}
      />
      {children}
    </div>
  );
}
