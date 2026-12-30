import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";

interface TooltipProps {
  anchorRef: React.RefObject<HTMLElement>;
  open: boolean;
  children: ReactNode;

  /* Layout */
  offset?: number;
  margin?: number;
  maxWidth?: number;

  /* Animation */
  animate?: boolean;
  showArrow?: boolean;
  showShadow?: boolean;

  /* Styling */
  fontSize?: string;
  fontWeight?: string;
  bubbleClass?: string;

  /* NEW → Arrow alignment: start | center | end */
  arrowAlign?: "start" | "center" | "end";

  /* NEW → Tooltip placement: top | bottom */
  placement?: "top" | "bottom";
}

export function Tooltip({
  anchorRef,
  open,
  children,

  /* DEFAULTS */
  offset = 14,
  margin = 8,
  maxWidth = 380,
  animate = true,
  showArrow = true,
  showShadow = true,
  fontSize = "12px",
  fontWeight = "500",
  bubbleClass = "",
  arrowAlign = "center",      // << default
  placement = "top"            // << default
}: TooltipProps) {

  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: 0, top: 0, arrowOffset: 0 });

  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 0
  }));

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !bubbleRef.current) return;

    const rect = anchorRef.current.getBoundingClientRect();
    const width = bubbleRef.current.offsetWidth;

    const centerX = rect.left + window.scrollX + rect.width / 2;
    const bubbleHalf = width / 2;

    const minX = margin + bubbleHalf;
    const maxX = viewport.w - margin - bubbleHalf;

    const clampedX = Math.max(minX, Math.min(maxX, centerX));

    setPos({
      left: clampedX,
      top:
        placement === "top"
          ? rect.top + window.scrollY - offset
          : rect.bottom + window.scrollY + offset,
      arrowOffset: centerX - clampedX
    });

  }, [open, viewport.w, anchorRef, placement, offset, margin]);

  if (!open) return null;

  /* Arrow alignment offset */
  const arrowLeft = (() => {
    if (!bubbleRef.current) return "50%";

    switch (arrowAlign) {
      case "start":
        return `calc(0% + 12px)`;   // slight inset
      case "end":
        return `calc(100% - 12px)`;
      case "center":
      default:
        return `calc(50% + ${pos.arrowOffset}px)`;
    }
  })();

  const bubbleStyles: React.CSSProperties = {
    fontSize,
    fontWeight,
    maxWidth,
    width: "max-content",
    whiteSpace: "normal",
    overflowWrap: "break-word",
  };

  const bubbleClasses = `
    relative bg-[var(--bg-light)] text-[var(--text-inverse)]
    px-2 py-1.5 rounded-md
    whitespace-normal break-words
    ${showShadow ? "shadow-lg" : ""}
    ${bubbleClass}
  `;

  const tooltipBubble = (
    <div ref={bubbleRef} className={bubbleClasses} style={bubbleStyles}>
      <span className="relative z-10 block break-words">{children}</span>

      {showArrow && (
        <div
          className={`absolute ${placement === "top" ? "-bottom-1" : "-top-1"}`}
          style={{
            left: arrowLeft,
            zIndex: -1
          }}
        >
          <div
            className={`
              h-2 w-2 rotate-45 bg-[var(--bg-light)]
              ${showShadow ? "shadow-[0_1px_2px_rgba(0,0,0,0.25)]" : ""}
            `}
            style={{ zIndex: -1 }}
          />
        </div>
      )}
    </div>
  );

  return (
    <div
      className="fixed z-50 pointer-events-none"
      style={{
        top: pos.top,
        left: pos.left,
        transform: "translateX(-50%)"
      }}
    >
      {animate ? (
        <motion.div
          initial={{ opacity: 0, y: placement === "top" ? 6 : -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: placement === "top" ? 6 : -6 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
        >
          {tooltipBubble}
        </motion.div>
      ) : (
        tooltipBubble
      )}
    </div>
  );
}
