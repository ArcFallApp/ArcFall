import { useEffect, useRef, useState } from "react";
import { ipc } from "../../lib/ipc";
import { useDecorMoments } from "./useDecorMoments";

type Total = { files: number; bytes: number };

/** The year's count from the local file, read again each time the bubble opens and each time a
 * download is recorded (so the first open after one shows the new count at once). A failed read: null. */
export function useYearSummary(year: number | null, open: boolean): Total | null {
  const [total, setTotal] = useState<Total | null>(null);
  const wasOpen = useRef(false);
  const lastYear = useRef<number | null>(null);
  const rev = useDecorMoments(s => s.yearStatsRev);
  const lastRev = useRef(rev);
  useEffect(() => {
    const opened = open && !wasOpen.current;
    wasOpen.current = open;
    const yearChanged = year !== lastYear.current;
    lastYear.current = year;
    const recorded = rev !== lastRev.current;
    lastRev.current = rev;
    if (year == null) {
      setTotal(null);
      return;
    }
    if (!opened && !yearChanged && !recorded) return;
    let live = true;
    Promise.resolve()
      .then(() => ipc.yearStatsGet({ year }))
      .then(got => live && setTotal(got), () => live && setTotal(null));
    return () => {
      live = false;
    };
  }, [year, open, rev]);
  return year == null ? null : total;
}
