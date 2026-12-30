// Maps a raw yt-dlp failure line (the last stderr line the backend reports) to an i18n key for a
// readable message. Unknown errors return null: the caller then shows the raw line. The raw line
// always stays in the download's log.

import type { CookieBrowser, ToolName, ToolReport } from "./ipc/types";

const K = "notification.messages.downloadError.";
const BOT_CHECK = `${K}botCheck`;
const LOGIN_REQUIRED = `${K}loginRequired`;
/** A login wall where being logged in may not be enough (the account must be a member). */
const MEMBERS_ONLY = `${K}membersOnly`;
/** A site change the installed yt-dlp cannot follow: a newer yt-dlp usually fixes it. */
const YTDLP_OUTDATED = `${K}ytdlpOutdated`;

/** What the failed run sent: the browser its cookies came from, absent when it sent none. */
export interface DownloadErrorContext {
  cookiesBrowser?: CookieBrowser;
  /** The yt-dlp in use is not ArcFall's own copy: ArcFall cannot update it. */
  ytdlpFromSystem?: boolean;
}

// Patterns checked against yt-dlp 2026.12.06 (yt_dlp/cookies.py, extractor/common.py
// `_login_hint`, extractor/youtube/_video.py playability reasons).
const RULES: Array<[RegExp, string]> = [
  // YouTube's bot check / rate limit: the IP is temporarily flagged after many requests.
  [/confirm you.re not a bot|HTTP Error 429|Too Many Requests/i, BOT_CHECK],
  // --cookies-from-browser failures: always "Chrome" in the text, whatever Chromium browser it was.
  [/Could not copy .* cookie database/i, `${K}cookiesLocked`],
  [/Failed to decrypt with DPAPI|failed to decrypt cookie/i, `${K}cookiesDecrypt`],
  [/could not find \w+ cookies database/i, `${K}cookiesBrowserMissing`],
  // Login walls: YouTube's members-only reasons, then yt-dlp's own hint and YouTube's age gate.
  [/members-only|channel.s members/i, MEMBERS_ONLY],
  [
    /Sign in to confirm your age|only available for registered users|Use --cookies-from-browser or --cookies|Use --cookies, --cookies-from-browser/i,
    LOGIN_REQUIRED
  ],
  [/Requested format is not available/i, "notification.messages.downloadError.formatUnavailable"],
  [/Video unavailable|video is unavailable|Private video|This video has been removed/i, "notification.messages.downloadError.videoUnavailable"],
  [/Unsupported URL/i, "notification.messages.downloadError.unsupportedUrl"],
  // ArcFall's own check before yt-dlp starts (download_commands / process_supervisor).
  [/^The cookie file was not found/, "notification.messages.downloadError.cookieFileMissing"],
  // The private copy each run makes of the cookie file (download/cookie_copy.rs).
  [/^The cookie file could not be (read|prepared)\./, "notification.messages.downloadError.cookieFileUnreadable"],
  // The profile's saved secrets could not be filled in at the start (settings/secrets.rs).
  [/^A saved secret of this profile could not be opened/, `${K}secretUnreadable`],
  [/^The saved secrets (come from a newer ArcFall|could not be read and cannot be changed)/, `${K}secretsUnavailable`],
  // The profile's --exec command exited non-zero (yt-dlp 2026.12.06 postprocessor/exec.py, raised
  // through YoutubeDL pre_process "Preprocessing: …" or post_process "Postprocessing: …").
  [/(Pre|Post)processing: Command returned error code -?\d+/, `${K}execFailed`],
  // A stored dangerous value a newer rule refuses (download/args_builder.rs): the download stops.
  // The row is named, as the two commands share one reason sentence.
  [/^The raw arguments of this profile are no longer allowed: /, `${K}dangerInvalidRawArgs`],
  [/^A dangerous setting of this profile is no longer valid \(execBefore\): /, `${K}dangerInvalidExecBefore`],
  [/^A dangerous setting of this profile is no longer valid \(execAfter\): /, `${K}dangerInvalidExecAfter`],
  [/^A dangerous setting of this profile is no longer valid \(postprocessorArgs\): /, `${K}dangerInvalidPostprocessorArgs`],
  // The start check of the profile's cookie / archive file (security/download_policy.rs).
  [/^Invalid file( folder)?: /, "notification.messages.downloadError.profileFileRefused"],
  // The format window's fetch (download/metadata_service.rs fetch_formats).
  [/^Timed out fetching formats\./, "askFormat.error.timeout"],
  [/^yt-dlp returned no formats data\./, "askFormat.error.noData"],
  [/^Could not start yt-dlp\./, "askFormat.error.spawn"],
  // A stream that is live now or has not started (download/metadata_service.rs live_refusal), and
  // YouTube's own not-started wording when the details pull could not tell.
  [/^This is a live stream: live streams are not supported yet\./, `${K}liveUnsupported`],
  [/^This live stream has not started yet \(starts at \d+\)\./, `${K}liveNotStartedAt`],
  [/^This live stream has not started yet\./, `${K}liveNotStarted`],
  [/^ERROR: \[youtube\] [^:\s]+: (This live event will begin|Premieres in|Premiere will begin)/i, `${K}liveNotStarted`],
  // Last, so a clearer reason in the same line wins: yt-dlp ends a failure it thinks is its own
  // bug with "Confirm you are on the latest version" (utils bug_reports_message); the other two
  // are the usual "the site changed" extractor failures.
  [/Confirm you are on the latest version|Signature extraction failed|Unable to extract/i, YTDLP_OUTDATED]
];

const COMPONENT_MESSAGE_KEYS: Record<ToolName, string> = {
  ytdlp: "notification.messages.downloadError.missingYtdlp",
  ffmpeg: "notification.messages.downloadError.missingFfmpeg",
  deno: "notification.messages.downloadError.missingDeno"
};

export function componentMessageKey(tool: ToolName): string {
  return COMPONENT_MESSAGE_KEYS[tool];
}

function isYouTubeUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com");
  } catch {
    return false;
  }
}

// Which managed component (if any) a failed download points at.
export function componentForDownloadError(
  raw: string | null | undefined,
  url: string | undefined,
  tools: ToolReport[] | null
): ToolName | null {
  if (!raw) return null;
  if (/yt-dlp executable not found/.test(raw)) return "ytdlp";
  if (/ffmpeg|ffprobe/i.test(raw) && /not found|not installed/i.test(raw)) return "ffmpeg";
  if (/JavaScript runtime|challenge solving|\bnsig\b/i.test(raw)) return "deno";
  // Fallback guess only when the error has no clearer message of its own (or is the format or
  // extraction error a missing JS runtime typically causes).
  const knownKey = downloadErrorKey(raw);
  const vague = knownKey === null || knownKey === "notification.messages.downloadError.formatUnavailable" || knownKey === YTDLP_OUTDATED;
  if (isYouTubeUrl(url) && vague) {
    const deno = tools?.find(t => t.tool === "deno");
    if (deno && (deno.state === "missing" || deno.state === "outdated")) return "deno";
  }
  return null;
}

function ruleKey(raw: string): string | null {
  for (const [pattern, key] of RULES) {
    if (pattern.test(raw)) return key;
  }
  return null;
}

/** The key without the run's context: a members-only wall reads as any other login wall. */
function baseKey(raw: string): string | null {
  const key = ruleKey(raw);
  return key === MEMBERS_ONLY ? LOGIN_REQUIRED : key;
}

/**
 * The i18n key for a raw failure line. With `ctx` (what the run sent), the login and bot-check
 * messages say whether browser cookies could help; without it they read as before.
 */
export function downloadErrorKey(raw: string | null | undefined, ctx?: DownloadErrorContext): string | null {
  if (!raw) return null;
  const key = baseKey(raw);
  if (!ctx) return key;
  if (key === YTDLP_OUTDATED && ctx.ytdlpFromSystem) return `${K}ytdlpOutdatedSystem`;
  const withCookies = Boolean(ctx.cookiesBrowser && ctx.cookiesBrowser !== "none");
  if (key === BOT_CHECK && !withCookies) return `${K}botCheckNoCookies`;
  if (key === LOGIN_REQUIRED && withCookies) {
    return ruleKey(raw) === MEMBERS_ONLY ? `${K}membersOnlyWithCookies` : `${K}loginRequiredWithCookies`;
  }
  return key;
}

/** True when "Retry with cookies" may help: a login wall or bot check in a run without cookies. */
export function offersCookieRetry(raw: string | null | undefined, ctx: DownloadErrorContext): boolean {
  if (!raw || (ctx.cookiesBrowser && ctx.cookiesBrowser !== "none")) return false;
  const key = baseKey(raw);
  return key === BOT_CHECK || key === LOGIN_REQUIRED;
}

/** True when "Update and retry" may help: a site change, with ArcFall's own yt-dlp. */
export function offersYtdlpUpdate(raw: string | null | undefined, ctx: DownloadErrorContext): boolean {
  return Boolean(raw) && !ctx.ytdlpFromSystem && baseKey(raw as string) === YTDLP_OUTDATED;
}

/** True when the scan found yt-dlp outside ArcFall's folder (ArcFall does not update that one). */
export function ytdlpFromSystem(tools: ToolReport[] | null | undefined): boolean {
  return tools?.find(t => t.tool === "ytdlp")?.source === "system";
}

/** True when the run failed because the asked format does not exist: "Pick a format" may help. */
export function offersFormatPick(raw: string | null | undefined): boolean {
  return Boolean(raw) && baseKey(raw as string) === "notification.messages.downloadError.formatUnavailable";
}

/** The readable message for `raw` with `{browser}` filled in, or null for an unknown error. */
export function downloadErrorText(
  raw: string | null | undefined,
  ctx: DownloadErrorContext,
  t: (key: string) => string
): string | null {
  const key = downloadErrorKey(raw, ctx);
  if (!key) return null;
  const browser =
    ctx.cookiesBrowser && ctx.cookiesBrowser !== "none"
      ? t(`settings.option.browser.${ctx.cookiesBrowser}`)
      : t("url.cookie.theBrowser");
  // A function replacement, so a name with $& is never read as a pattern.
  return t(key)
    .replace(/\{browser\}/g, () => browser)
    .replace(/\{time\}/g, () => startTime(raw as string, t));
}

/** A not-started stream's start (Unix seconds in ArcFall's line) in the app language's format. */
function startTime(raw: string, t: (key: string) => string): string {
  const at = Number(/starts at (\d+)\)/.exec(raw)?.[1]);
  const date = new Date(at * 1000);
  const opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  // A language added without its own date locale falls back to the system's, never throws.
  try {
    return date.toLocaleString(t("common.dateLocale"), opts);
  } catch {
    return date.toLocaleString(undefined, opts);
  }
}
