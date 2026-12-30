import { useEffect, useRef, useState } from "react";
import type { DownloadItem } from "../../types";
import type { SparkTone } from "./dayDecor";
import type { EffectiveDecor } from "./useDayDecor";

/** How long a card's state may still change after it turns "completed" before it plays. */
const SETTLE_MS = 250;

/** What a card needs of the day; null when decorations are off. Read once for the whole grid. */
export type FinishDecor = Pick<EffectiveDecor, "motion" | "sparkTone" | "doneSpark">;

/**
 * A card's finish sparkle: `run` grows each time the card turns "completed" while it is shown — a
 * card already finished when it appears (another view, a new launch) does not count, nor one that
 * made no new file (already downloaded, a trial). Only with decorations and the sparkle setting on and motion allowed; the
 * tone is the day's at that moment.
 */
export function useCardFinish(
  item: Pick<DownloadItem, "status" | "skipped" | "dryRun">,
  decor: FinishDecor | null
): {
  run: number;
  tone: SparkTone;
} {
  const prev = useRef(item.status);
  const latest = useRef({ item, decor });
  latest.current = { item, decor };
  const [finish, setFinish] = useState<{ run: number; tone: SparkTone }>({ run: 0, tone: "firuze" });

  useEffect(() => {
    const was = prev.current;
    prev.current = item.status;
    if (was === "completed" || item.status !== "completed") return;
    // A card's state comes in pieces (the finish, then its meta): wait for it to settle, so a late
    // "already downloaded" still stops it and a flicker back and forth plays once.
    const timer = setTimeout(() => {
      const { item: now, decor: day } = latest.current;
      if (now.status !== "completed" || now.skipped || now.dryRun || !day?.motion || !day.doneSpark) return;
      const tone = day.sparkTone;
      setFinish(f => ({ run: f.run + 1, tone }));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [item.status]);

  return finish;
}
