import {
  PropsWithChildren,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { motion, AnimatePresence } from "framer-motion";
import { LayerPortal } from "./LayerPortal";
import { useOutsideDismiss } from "./hooks/useOutsideDismiss";
import { useEscapeClose } from "./hooks/useEscapeClose";

type Placement =
  | "bottom-start"
  | "bottom-center"
  | "bottom-end"
  | "top-start"
  | "top-center"
  | "top-end";

interface Props {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  onClose?: () => void;

  placement?: Placement;
  offset?: number;
  gap?: number;
  matchWidth?: boolean;

  className?: string;
  contentClassName?: string;
  zIndex?: number;

  withArrow?: boolean;
  arrowSize?: number;
  arrowColor?: string;

  topBoundary?: number;
}

export function Popover({
  open,
  anchorRef,
  onClose,

  placement = "bottom-center",
  offset = 8,
  gap = 0,
  matchWidth = false,

  className = "",
  contentClassName = "",
  zIndex = 60,

  withArrow = true,
  arrowSize = 10,
  arrowColor,

  topBoundary = 0,

  children
}: PropsWithChildren<Props>) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const [effectivePlacement, setEffectivePlacement] =
    useState<Placement>(placement);

  const computePosition = () => {
    const anchor = anchorRef.current;
    const content = contentRef.current;
    if (!anchor || !content) return;

    const rect = anchor.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();

    const contentWidth = matchWidth ? rect.width : contentRect.width;
    const contentHeight = contentRect.height;

    const margin = 12;
    const minTop = topBoundary + margin;
    const totalOffset = offset + gap;

    const wantsBottom = placement.startsWith("bottom");
    const align =
      placement.endsWith("start")
        ? "start"
        : placement.endsWith("end")
          ? "end"
          : "center";

    let placeBottom = wantsBottom;

    let top = placeBottom
      ? rect.bottom + totalOffset
      : rect.top - totalOffset - contentHeight;

    // 🔁 AUTO FLIP
    if (!placeBottom && top < minTop) {
      placeBottom = true;
      top = rect.bottom + totalOffset;
    }

    // 🔒 FINAL TOP CLAMP (header'a asla girme)
    if (top < minTop) {
      top = minTop;
    }


    if (
      placeBottom &&
      top + contentHeight > window.innerHeight - margin
    ) {
      placeBottom = false;
      top = rect.top - totalOffset - contentHeight;
    }

    let left: number;

    if (align === "center") {
      left = rect.left + rect.width / 2 - contentWidth / 2;
    } else if (align === "end") {
      left = rect.right - contentWidth;
    } else {
      left = rect.left;
    }

    const maxLeft = window.innerWidth - contentWidth - margin;
    left = Math.max(margin, Math.min(left, maxLeft));

    // 🔑 Arrow her zaman anchor ortasına bakar
    const arrowLeftRaw =
      rect.left + rect.width / 2 - left;

    const arrowMin = arrowSize;
    const arrowMax = contentWidth - arrowSize;

    const arrowLeft = Math.max(
      arrowMin,
      Math.min(arrowLeftRaw, arrowMax)
    );

    const finalPlacement = placeBottom
      ? placement.replace("top", "bottom")
      : placement.replace("bottom", "top");

    setEffectivePlacement(finalPlacement as Placement);

    setStyle({
      position: "fixed",
      top,
      left,
      minWidth: matchWidth ? rect.width : undefined,
      width: matchWidth ? rect.width : undefined,
      ["--arrow-left" as any]: `${arrowLeft}px`,
      ["--arrow-size" as any]: `${arrowSize}px`,
      ["--arrow-bg" as any]: arrowColor ?? "inherit"

      // ["--arrow-left" as any]: `${arrowLeft}px`,
      // ["--arrow-size" as any]: `${arrowSize}px`
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    const raf = requestAnimationFrame(computePosition);
    return () => cancelAnimationFrame(raf);
  }, [open, placement, offset, gap, matchWidth]);

  useEffect(() => {
    if (!open) return;
    const handle = () => computePosition();
    window.addEventListener("resize", handle);
    window.addEventListener("scroll", handle, true);
    return () => {
      window.removeEventListener("resize", handle);
      window.removeEventListener("scroll", handle, true);
    };
  }, [open]);

  useOutsideDismiss({
    enabled: open,
    refs: [contentRef, anchorRef],
    onDismiss: () => onClose?.()
  });

  useEscapeClose(open, () => onClose?.());

  if (open && !anchorRef.current) return null;

  const arrowOnTop = effectivePlacement.startsWith("top");

  return (
    <LayerPortal>
      <AnimatePresence>
        {open && (
          <motion.div
            style={{
              position: "fixed",
              inset: 0,
              zIndex,
              pointerEvents: "none"
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              ref={contentRef}
              data-placement={effectivePlacement}
              style={style}
              initial={{
                opacity: 0,
                y: arrowOnTop ? -6 : 6,
                scale: 0.98
              }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{
                opacity: 0,
                y: arrowOnTop ? -6 : 6,
                scale: 0.98
              }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className={`relative pointer-events-auto popover ${withArrow ? "" : "popover-no-arrow"} ${className}`}
            >
              <div className={contentClassName}>{children}</div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </LayerPortal>
  );
}
