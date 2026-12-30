import { useEffect } from "react";
import { ipc } from "../lib/ipc";
import { useDownloads } from "../store/useDownloads";

// Logs are not kept across a reload (only the cards are): a restored card shown in the terminal
// view reads its lines from Rust, which kept them for the whole session.
export function useSeedLogs(id: string | undefined, hasLogs: boolean) {
  useEffect(() => {
    if (!id || hasLogs) return;
    try {
      void ipc
        .getLogs({ id })
        .then(res => {
          if (res?.lines?.length) useDownloads.getState().seedLogs(id, res.lines);
        })
        .catch(() => {});
    } catch {
      // no bridge (browser preview, tests): the log stays empty
    }
  }, [id, hasLogs]);
}
