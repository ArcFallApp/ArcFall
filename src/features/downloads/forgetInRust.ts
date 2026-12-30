import { ipc } from "../../lib/ipc";

/** A card was removed: Rust drops that job's status, log and frozen copy. Rust refuses a job that
 *  is still running; either way nothing is shown to the user. */
export function forgetInRust(id: string): void {
  try {
    void ipc.forgetDownload?.({ id })?.catch(() => {});
  } catch {
    // no backend attached: nothing to forget
  }
}
