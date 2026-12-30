/**
 * Returns true only for well-formed `https://` URLs.
 *
 * Used to gate rendering of remote, untrusted URLs (e.g. yt-dlp-provided
 * thumbnail URLs) as `<img src>` — rejects `http://`, `data:`, `file:`,
 * `javascript:`, and any other scheme, as well as malformed values.
 */
export function isSafeThumbUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}
