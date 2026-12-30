// The link's info for the parts and format windows: fetched once per window (a retry fetches
// again); an answer the parts window already fetched is used as it is.
import { useEffect, useRef, useState } from "react";
import { ipc } from "../../lib/ipc";
import { reportError } from "../../lib/errorHandler";
import type { VideoAnswer } from "../../lib/ipc/types";
import type { AskRequest } from "./useAskFormat";

export type Phase = { kind: "loading" } | { kind: "error"; raw: string } | { kind: "list"; answer: VideoAnswer };

/** `onPlaylist`: the link is a playlist or channel (no window asks for lists). */
export function useFormatsAnswer(request: AskRequest, profileId: string, onPlaylist: () => void) {
  const [phase, setPhase] = useState<Phase>(request.answer ? { kind: "list", answer: request.answer } : { kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const playlistRef = useRef(onPlaylist);
  playlistRef.current = onPlaylist;

  useEffect(() => {
    if (attempt === 0 && request.answer) return;
    let live = true;
    setPhase({ kind: "loading" });
    ipc
      .listFormats({ url: request.url, profileId })
      .then(answer => {
        if (!live) return;
        if (answer.kind === "playlist") playlistRef.current();
        else setPhase({ kind: "list", answer });
      })
      .catch(err => {
        if (live) setPhase({ kind: "error", raw: reportError(err, { source: "manual", info: request.url }) });
      });
    return () => {
      live = false;
    };
    // A new request mounts a new window (the host keys it), so only a retry fetches again here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  return { phase, retry: () => setAttempt(a => a + 1) };
}
