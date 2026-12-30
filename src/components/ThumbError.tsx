import { useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import { Tooltip } from "./Tooltip";

interface Props {
  /** Why it failed: the hover text and what a screen reader hears. */
  reason: string;
  /** A second, quieter line under the reason: where to try again. */
  hint?: string;
  iconSize?: number;
  /** Off where the row already has a hover text of its own (terminal list). */
  tooltip?: boolean;
}

/** Laid over a failed download's thumbnail: a see-through red veil with a "!". */
export function ThumbError({ reason, hint, iconSize = 22, tooltip = true }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  return (
    <div
      ref={ref}
      role="img"
      aria-label={reason}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="absolute inset-0 flex items-center justify-center bg-[color-mix(in_srgb,var(--state-err)_55%,transparent)]"
    >
      <AlertCircle size={iconSize} strokeWidth={2.5} className="text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)]" />
      {tooltip && (
        // Below: the tooltip's "top" puts its top edge, not its bottom, above the anchor.
        <Tooltip anchorRef={ref} open={hover} placement="bottom" offset={8} maxWidth={320} animate fontSize="12px">
          {reason}
          {hint && <span className="mt-1 block font-normal opacity-70">{hint}</span>}
        </Tooltip>
      )}
    </div>
  );
}
