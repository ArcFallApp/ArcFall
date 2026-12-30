import type { Chapter, SectionsChoice } from "../../lib/ipc/types";
import { checkRange, type RangeRow } from "./timeText";

type Item = SectionsChoice["items"][number];

/** Longest chapter title Rust takes as a part (characters); a longer one goes as a range. */
const TITLE_MAX = 300;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A title Rust takes as a chapter part: not blank, not too long, no control characters. */
const usableTitle = (title: string | null | undefined): title is string =>
  !!title && title.trim() !== "" && [...title].length <= TITLE_MAX && !CONTROL.test(title);

/** The parts window's answer: picked chapters (titled ones by title, others as a range), then the
 * good range rows. Parts whose file names would be the same (same title, same whole seconds) are
 * kept once: the second would overwrite the first. Null when nothing is chosen. */
export function buildSections(
  chapters: Chapter[],
  picked: number[],
  rows: RangeRow[],
  durationSec: number | null,
  exact: boolean
): SectionsChoice | null {
  const items: Item[] = [];
  const seen = new Set<string>();
  const add = (item: Item) => {
    // Same rule as Rust's PART_SUFFIX: title, then start and end in whole seconds.
    const whole = (x: number | null | undefined) => (x == null ? "" : String(Math.floor(x)));
    const key = `${item.title ?? ""}|${whole(item.start)}|${whole(item.end)}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  for (const i of picked) {
    const ch = chapters[i];
    if (!ch) continue;
    add(usableTitle(ch.title) ? { title: ch.title, start: ch.startSec, end: ch.endSec } : { start: ch.startSec, end: ch.endSec });
  }
  for (const row of rows) {
    const r = checkRange(row, durationSec);
    if (r.kind !== "ok") continue;
    add({ start: r.start, end: r.end ?? durationSec });
  }
  return items.length ? { items, exact } : null;
}
