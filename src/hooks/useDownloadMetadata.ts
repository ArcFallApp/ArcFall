import { useMemo } from "react";

/**
 * What the UI knows about the URL in the input box before a download starts.
 *
 * This hook does no network I/O at all, so links typed in the box are never sent to a
 * third-party service. The real title arrives from yt-dlp once the download is queued (download:meta events); the only thing
 * derived here is the YouTube thumbnail, which follows from the video id alone.
 */
export type DownloadMetadata = {
  thumb: string | null;
  displayTitle: string;
};

const getYouTubeId = (url: string) => {
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtube.com")) return u.searchParams.get("v");
    if (u.hostname.includes("youtu.be")) return u.pathname.slice(1);
    return null;
  } catch {
    return null;
  }
};

const fallbackThumb = (url: string) => {
  const id = getYouTubeId(url);
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
};

export function useDownloadMetadata(url: string | null | undefined): DownloadMetadata {
  return useMemo(() => ({ thumb: url ? fallbackThumb(url) : null, displayTitle: "~" }), [url]);
}
