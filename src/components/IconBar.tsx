import { useEffect, useRef, useState, type RefObject, type MutableRefObject } from "react";
import { Tooltip } from "./Tooltip";

export interface IconConfig {
  id: string;
  icon: JSX.Element;
  tooltip: string;
  onClick: () => void;
  placement?: "top" | "bottom";
  showArrow?: boolean;
  maxWidth?: number;
  bounce?: boolean;
  divider?: boolean;
  externalRef?: MutableRefObject<HTMLButtonElement | null> | RefObject<HTMLButtonElement>;
  tooltipOffset?: number;
  tooltipPlacement?: "top" | "bottom";
}


export function IconBar({
  icons,
  onOutsideClick,
  onAnyClick,
  disabled = false
}: {
  icons: IconConfig[];
  onOutsideClick?: (target: Node) => void;
  onAnyClick?: (id: string) => void;
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);

  const triggerBounce = (id: string) => {
    const el = refs.current[id];
    if (!el) return;
    el.classList.remove("icon-bounce");
    // force reflow so the animation can retrigger
    void el.offsetWidth;
    el.classList.add("icon-bounce");
  };

  useEffect(() => {
    if (!onOutsideClick) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (containerRef.current && !containerRef.current.contains(target)) {
        onOutsideClick(target);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [onOutsideClick]);

  return (
    <div ref={containerRef} className="flex items-center gap-1">
      {icons.map((item, index) => (
        <div key={item.id} className="flex items-center gap-2">
          
          {/* Button */}
          <button
            ref={(el) => {
              refs.current[item.id] = el;
              if (item.externalRef && "current" in item.externalRef) {
                // eslint-disable-next-line @typescript-eslint/ban-ts-comment
                // @ts-ignore allow assigning when MutableRefObject is provided
                item.externalRef.current = el;
              }
            }}
            onMouseEnter={() => {
              if (disabled) return;
              setHovered(item.id);
            }}
            onMouseLeave={() => setHovered(null)}
            onClick={() => {
              if (disabled) return;
              onAnyClick?.(item.id);
              if (item.bounce) triggerBounce(item.id);
              item.onClick();
            }}
            type="button"
            disabled={disabled}
            className={`text-[var(--accent)] p-1 rounded ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
          >
            {item.icon}
          </button>

          {/* Tooltip */}
          {hovered === item.id && !disabled && (
            <Tooltip
              anchorRef={{ current: refs.current[item.id] }}
              open={true}
              placement={item.tooltipPlacement ?? item.placement ?? "bottom"}
              offset={item.tooltipOffset}
              maxWidth={item.maxWidth ?? 280}
              showArrow={item.showArrow ?? true}
              fontSize="11px"
              fontWeight="500"
            >
              {item.tooltip}
            </Tooltip>
          )}

          {/* Divider (ikonlar arası, sonuncuda yok) */}
          {(item.divider ?? false) && index < icons.length - 1 && (
            <div className="w-px h-5 bg-white/60" />
          )}
        </div>
      ))}
    </div>
  );
}
