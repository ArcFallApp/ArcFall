import { describe, expect, it } from "vitest";
import {
  componentForDownloadError,
  downloadErrorKey,
  downloadErrorText,
  offersCookieRetry,
  offersFormatPick,
  offersYtdlpUpdate,
  ytdlpFromSystem
} from "./downloadErrorMessage";
import type { ToolReport } from "./ipc/types";

const tools = (deno: ToolReport["state"]): ToolReport[] => [
  { tool: "ytdlp", state: "ok" },
  { tool: "ffmpeg", state: "ok" },
  { tool: "deno", state: deno }
];
const YT = "https://www.youtube.com/watch?v=abc";
const FORMAT_ERR = "ERROR: [youtube] abc: Requested format is not available";

describe("componentForDownloadError", () => {
  it("maps the missing yt-dlp message", () => {
    expect(componentForDownloadError("yt-dlp executable not found", undefined, null)).toBe("ytdlp");
  });
  it("maps ffmpeg not installed", () => {
    expect(
      componentForDownloadError(
        "ERROR: You have requested merging of multiple formats but ffmpeg is not installed. Aborting due to --abort-on-error",
        undefined,
        null
      )
    ).toBe("ffmpeg");
  });
  it("maps ffprobe and ffmpeg not found", () => {
    expect(componentForDownloadError("ERROR: Postprocessing: ffprobe and ffmpeg not found.", undefined, null)).toBe("ffmpeg");
  });
  it("maps a missing JavaScript runtime to deno", () => {
    expect(
      componentForDownloadError("WARNING: [youtube] No supported JavaScript runtime could be found.", undefined, null)
    ).toBe("deno");
  });
  it("blames deno for a YouTube failure when deno is missing", () => {
    expect(componentForDownloadError(FORMAT_ERR, YT, tools("missing"))).toBe("deno");
  });
  it("blames deno for a YouTube failure when deno is outdated", () => {
    expect(componentForDownloadError(FORMAT_ERR, "https://youtu.be/abc", tools("outdated"))).toBe("deno");
  });
  it("keeps the bot-check message instead of blaming deno", () => {
    expect(componentForDownloadError("ERROR: [youtube] abc: Sign in to confirm you're not a bot", YT, tools("missing"))).toBeNull();
  });
  it("keeps the video-unavailable message instead of blaming deno", () => {
    expect(componentForDownloadError("ERROR: [youtube] abc: Video unavailable", YT, tools("missing"))).toBeNull();
  });
  it("blames deno for an unknown YouTube error when deno is missing", () => {
    expect(componentForDownloadError("ERROR: [youtube] abc: something odd", YT, tools("missing"))).toBe("deno");
  });
  it("does not match nsig inside another word", () => {
    expect(componentForDownloadError("ERROR: unsigned thing happened", undefined, null)).toBeNull();
  });
  it("does not blame deno when it is ok", () => {
    expect(componentForDownloadError(FORMAT_ERR, YT, tools("ok"))).toBeNull();
  });
  it("does not blame deno for a non-YouTube URL", () => {
    expect(componentForDownloadError(FORMAT_ERR, "https://vimeo.com/123", tools("missing"))).toBeNull();
  });
  it("returns null for empty errors", () => {
    expect(componentForDownloadError(null, YT, tools("missing"))).toBeNull();
  });
});

describe("downloadErrorKey", () => {
  it("bot check", () => {
    expect(downloadErrorKey("ERROR: Sign in to confirm you're not a bot")).toBe("notification.messages.downloadError.botCheck");
  });
  it("format unavailable", () => {
    expect(downloadErrorKey(FORMAT_ERR)).toBe("notification.messages.downloadError.formatUnavailable");
  });
  it("video unavailable", () => {
    expect(downloadErrorKey("ERROR: [youtube] abc: Video unavailable")).toBe("notification.messages.downloadError.videoUnavailable");
    // yt-dlp's other wording, seen live for a removed id.
    expect(downloadErrorKey("ERROR: [youtube] aaaaaaaaaaa: This video is unavailable")).toBe(
      "notification.messages.downloadError.videoUnavailable"
    );
  });
  it("cookie file missing (start and every run)", () => {
    expect(downloadErrorKey("The cookie file was not found: C:\\Users\\u\\cookies.txt")).toBe(
      "notification.messages.downloadError.cookieFileMissing"
    );
  });
  it("cookie file copy failed (download_commands / metadata_service)", () => {
    for (const raw of ["The cookie file could not be read.", "The cookie file could not be prepared."]) {
      expect(downloadErrorKey(raw)).toBe("notification.messages.downloadError.cookieFileUnreadable");
    }
  });
  it("a cookie or archive file the start check refuses", () => {
    for (const raw of [
      "Invalid file folder: sensitive directory is blocked.",
      "Invalid file: no file name.",
      "Invalid file: contains unsupported control characters."
    ]) {
      expect(downloadErrorKey(raw)).toBe("notification.messages.downloadError.profileFileRefused");
    }
  });
  it("a saved secret that cannot be used blocks the start (settings/secrets.rs)", () => {
    expect(
      downloadErrorKey("A saved secret of this profile could not be opened on this computer. Enter it again in Settings.")
    ).toBe("notification.messages.downloadError.secretUnreadable");
    for (const raw of [
      "The saved secrets come from a newer ArcFall and cannot be changed.",
      "The saved secrets could not be read and cannot be changed now. Restart ArcFall."
    ]) {
      expect(downloadErrorKey(raw), raw).toBe("notification.messages.downloadError.secretsUnavailable");
    }
  });
  it("unsupported url", () => {
    expect(downloadErrorKey("ERROR: Unsupported URL: https://x.test")).toBe("notification.messages.downloadError.unsupportedUrl");
  });
});

// Real yt-dlp 2026.12.06 lines (yt_dlp/cookies.py, extractor/common.py, extractor/youtube/_video.py).
const K = "notification.messages.downloadError.";
const HINT =
  "Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies";
const BOT = `ERROR: [youtube] abc: Sign in to confirm you're not a bot. ${HINT}`;
const AGE = `ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users. ${HINT}`;
const MEMBERS =
  "ERROR: [youtube] abc: Join this channel to get access to members-only content like this video, and other exclusive perks.";
const REGISTERED = `ERROR: [vimeo] 123: This video is only available for registered users. ${HINT}`;
const LOCKED = "ERROR: Could not copy Chrome cookie database. See  https://github.com/yt-dlp/yt-dlp/issues/7271  for more info";
const DPAPI = "ERROR: Failed to decrypt with DPAPI. See  https://github.com/yt-dlp/yt-dlp/issues/10927  for more info";
const MISSING = 'ERROR: could not find opera cookies database in "C:\\Users\\u\\AppData\\Roaming\\Opera Software\\Opera Stable"';
const off = { cookiesBrowser: undefined };
const on = { cookiesBrowser: "chrome" as const };

describe("cookie and login errors", () => {
  it("bot check without context keeps the old key", () => {
    expect(downloadErrorKey(BOT)).toBe(`${K}botCheck`);
  });
  it("bot check: cookies off adds the cookie hint, cookies on keeps the plain one", () => {
    expect(downloadErrorKey(BOT, off)).toBe(`${K}botCheckNoCookies`);
    expect(downloadErrorKey(BOT, on)).toBe(`${K}botCheck`);
    expect(downloadErrorKey("ERROR: HTTP Error 429: Too Many Requests", off)).toBe(`${K}botCheckNoCookies`);
  });
  it("a locked Chromium cookie database", () => {
    expect(downloadErrorKey(LOCKED, on)).toBe(`${K}cookiesLocked`);
  });
  it("cookies that cannot be decrypted", () => {
    expect(downloadErrorKey(DPAPI, on)).toBe(`${K}cookiesDecrypt`);
  });
  it("a browser that is not installed", () => {
    expect(downloadErrorKey(MISSING, on)).toBe(`${K}cookiesBrowserMissing`);
  });
  it("login required: the message depends on whether the run sent cookies", () => {
    for (const line of [AGE, REGISTERED]) {
      expect(downloadErrorKey(line, off), line).toBe(`${K}loginRequired`);
      expect(downloadErrorKey(line, on), line).toBe(`${K}loginRequiredWithCookies`);
    }
    // Members-only: without cookies it is a login wall like the others; with cookies the account
    // may simply not be a member, so the message says so.
    expect(downloadErrorKey(MEMBERS, off)).toBe(`${K}loginRequired`);
    expect(downloadErrorKey(MEMBERS, on)).toBe(`${K}membersOnlyWithCookies`);
    expect(downloadErrorKey(MEMBERS)).toBe(`${K}loginRequired`);
    expect(offersCookieRetry(MEMBERS, off)).toBe(true);
    expect(offersCookieRetry(MEMBERS, on)).toBe(false);
    expect(downloadErrorKey(AGE)).toBe(`${K}loginRequired`);
    // Sites with a password login get the longer hint (extractor/common.py `_login_hint` "any").
    const ANY = "ERROR: [site] 1: This video is only for subscribers. Use --cookies, --cookies-from-browser, --username and --password, --netrc-cmd, or --netrc (site) to provide account credentials.";
    expect(downloadErrorKey(ANY, off)).toBe(`${K}loginRequired`);
  });
  it("a private video that needs a login is a login error, a removed one is not", () => {
    expect(downloadErrorKey(`ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video. ${HINT}`, off)).toBe(
      `${K}loginRequired`
    );
    expect(downloadErrorKey("ERROR: [youtube] abc: Private video", off)).toBe(`${K}videoUnavailable`);
  });
  it("offers the cookie retry only for login/bot errors of a run without cookies", () => {
    expect(offersCookieRetry(AGE, off)).toBe(true);
    expect(offersCookieRetry(BOT, off)).toBe(true);
    expect(offersCookieRetry(AGE, on)).toBe(false);
    expect(offersCookieRetry(LOCKED, on)).toBe(false);
    expect(offersCookieRetry(FORMAT_ERR, off)).toBe(false);
  });
  it("fills the browser name, or a generic word when the run's browser is unknown", () => {
    const t = (key: string) =>
      ({
        [`${K}cookiesLocked`]: "{browser} is open, so its cookies can't be read.",
        "settings.option.browser.chrome": "Chrome",
        "url.cookie.theBrowser": "The browser"
      })[key] ?? key;
    expect(downloadErrorText(LOCKED, on, t)).toBe("Chrome is open, so its cookies can't be read.");
    expect(downloadErrorText(LOCKED, off, t)).toBe("The browser is open, so its cookies can't be read.");
    expect(downloadErrorText("something new", off, t)).toBeNull();
  });
});

describe("offersFormatPick", () => {
  it("only a format error offers Pick a format", () => {
    expect(offersFormatPick("ERROR: [youtube] x: Requested format is not available. Use --list-formats")).toBe(true);
    expect(offersFormatPick("ERROR: Private video")).toBe(false);
    expect(offersFormatPick(null)).toBe(false);
  });
});

describe("an outdated yt-dlp (update and retry)", () => {
  // yt-dlp's bug_reports_message ends extractor failures with this sentence.
  const broken =
    "ERROR: [youtube] abc: Unable to extract initial player response; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using  yt-dlp -U";
  const KEY = "notification.messages.downloadError.ytdlpOutdated";

  it("a site change yt-dlp asks to be updated for reads as an outdated yt-dlp", () => {
    expect(downloadErrorKey(broken)).toBe(KEY);
    expect(downloadErrorKey("ERROR: [youtube] abc: Signature extraction failed: Some formats may be missing")).toBe(KEY);
    expect(downloadErrorKey("ERROR: [vimeo] 1: Unable to extract config")).toBe(KEY);
  });

  it("a clearer reason in the same line wins", () => {
    expect(downloadErrorKey("ERROR: [youtube] abc: Private video. Confirm you are on the latest version")).toBe(
      "notification.messages.downloadError.videoUnavailable"
    );
  });

  it("only the app's own yt-dlp offers the button; a system copy gets its own message", () => {
    expect(offersYtdlpUpdate(broken, {})).toBe(true);
    expect(offersYtdlpUpdate(broken, { ytdlpFromSystem: true })).toBe(false);
    expect(offersYtdlpUpdate("ERROR: Private video", {})).toBe(false);
    expect(offersYtdlpUpdate(null, {})).toBe(false);
    expect(downloadErrorKey(broken, { ytdlpFromSystem: true })).toBe(`${KEY}System`);
  });

  it("ytdlpFromSystem reads the scan: only a yt-dlp found outside ArcFall is the system's", () => {
    const tool = (source: "app" | "system" | null): ToolReport =>
      ({ tool: "ytdlp", state: "ok", version: "2026.12.06", source }) as ToolReport;
    expect(ytdlpFromSystem([tool("system")])).toBe(true);
    expect(ytdlpFromSystem([tool("app")])).toBe(false);
    expect(ytdlpFromSystem(null)).toBe(false);
  });

  it("both languages have both messages", async () => {
    const { translations } = await import("../i18n/translations");
    for (const key of [KEY, `${KEY}System`]) {
      expect(translations.turkish[key], key).toBeTruthy();
      expect(translations.english[key], key).toBeTruthy();
    }
  });
});

describe("dangerous rows (3b-2)", () => {
  // yt-dlp 2026.12.06 postprocessor/exec.py and YoutubeDL.py (pre_process / post_process).
  it("a profile's command that failed says so, before and after the download", () => {
    expect(downloadErrorKey("ERROR: Postprocessing: Command returned error code 1")).toBe(
      "notification.messages.downloadError.execFailed"
    );
    expect(downloadErrorKey("ERROR: Preprocessing: Command returned error code 255")).toBe(
      "notification.messages.downloadError.execFailed"
    );
    expect(downloadErrorKey("ERROR: Postprocessing: Conversion failed!")).toBeNull();
  });

  it("a stored dangerous value no longer allowed names its row and the fix", () => {
    const command = "The command must be at most 1024 characters, on one line.";
    for (const [raw, key] of [
      [
        "The raw arguments of this profile are no longer allowed: ArcFall does not allow --exec in the raw arguments. Change them in Settings.",
        "dangerInvalidRawArgs"
      ],
      [`A dangerous setting of this profile is no longer valid (execBefore): ${command} Change it in Settings.`, "dangerInvalidExecBefore"],
      [`A dangerous setting of this profile is no longer valid (execAfter): ${command} Change it in Settings.`, "dangerInvalidExecAfter"],
      [
        "A dangerous setting of this profile is no longer valid (postprocessorArgs): The postprocessor arguments must look like Name:arguments, at most 1024 characters, on one line. Change it in Settings.",
        "dangerInvalidPostprocessorArgs"
      ]
    ]) {
      expect(downloadErrorKey(raw), raw).toBe(`notification.messages.downloadError.${key}`);
    }
  });

  it("both texts exist in Turkish and English", async () => {
    const { translations } = await import("../i18n/translations");
    for (const key of [
      "execFailed",
      "dangerInvalidRawArgs",
      "dangerInvalidExecBefore",
      "dangerInvalidExecAfter",
      "dangerInvalidPostprocessorArgs"
    ]) {
      expect(translations.turkish[`notification.messages.downloadError.${key}`], key).toBeTruthy();
      expect(translations.english[`notification.messages.downloadError.${key}`], key).toBeTruthy();
    }
  });
});

describe("live streams", () => {
  const K = "notification.messages.downloadError.";
  const LIVE = "This is a live stream: live streams are not supported yet.";
  const NOT_STARTED = "This live stream has not started yet.";
  const NOT_STARTED_AT = "This live stream has not started yet (starts at 1767225600).";
  const YT_BEGIN = "ERROR: [youtube] abc: This live event will begin in 3 hours.";
  const YT_PREMIERE = "ERROR: [youtube] abc: Premieres in 5 hours";

  it("maps ArcFall's own refusal lines and YouTube's not-started wording", () => {
    expect(downloadErrorKey(LIVE)).toBe(`${K}liveUnsupported`);
    expect(downloadErrorKey(NOT_STARTED)).toBe(`${K}liveNotStarted`);
    expect(downloadErrorKey(NOT_STARTED_AT)).toBe(`${K}liveNotStartedAt`);
    expect(downloadErrorKey(YT_BEGIN)).toBe(`${K}liveNotStarted`);
    expect(downloadErrorKey(YT_PREMIERE)).toBe(`${K}liveNotStarted`);
  });

  it("fills the start time in the app's language", () => {
    const dict = (locale: string): Record<string, string> => ({
      "common.dateLocale": locale,
      [`${K}liveNotStartedAt`]: "Starts: {time}."
    });
    const at = new Date(1767225600 * 1000);
    const opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
    for (const locale of ["tr-TR", "en-US"]) {
      const t = (key: string) => dict(locale)[key] ?? key;
      expect(downloadErrorText(NOT_STARTED_AT, {}, t)).toBe(`Starts: ${at.toLocaleString(locale, opts)}.`);
    }
  });

  it("reads YouTube's not-started wording only as YouTube's own reason", () => {
    expect(downloadErrorKey("ERROR: [vimeo] 1: Premieres in 5 hours")).not.toBe(`${K}liveNotStarted`);
    expect(downloadErrorKey("ERROR: [youtube] abc: Unable to download: title 'Premieres in May'")).not.toBe(`${K}liveNotStarted`);
    expect(downloadErrorKey("ERROR: something said: This live event will begin soon")).not.toBe(`${K}liveNotStarted`);
  });

  it("a language without a date locale still shows the start time", () => {
    const t = (key: string) => (key === `${K}liveNotStartedAt` ? "Starts: {time}." : key);
    const text = downloadErrorText(NOT_STARTED_AT, {}, t);
    expect(text).toBe(`Starts: ${new Date(1767225600 * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`);
  });

  it("offers no cookie retry, update or format pick", () => {
    for (const raw of [LIVE, NOT_STARTED, NOT_STARTED_AT, YT_BEGIN, YT_PREMIERE]) {
      expect(offersCookieRetry(raw, {})).toBe(false);
      expect(offersYtdlpUpdate(raw, {})).toBe(false);
      expect(offersFormatPick(raw)).toBe(false);
    }
  });

  it("both languages have the messages and a date locale", async () => {
    const { translations } = await import("../i18n/translations");
    for (const lang of ["english", "turkish"] as const) {
      for (const key of ["liveUnsupported", "liveNotStarted", "liveNotStartedAt"]) {
        expect(translations[lang][`${K}${key}`], `${lang} ${key}`).toBeTruthy();
      }
      expect(translations[lang][`${K}liveNotStartedAt`]).toContain("{time}");
      expect(translations[lang]["common.dateLocale"]).toBe(lang === "turkish" ? "tr-TR" : "en-US");
    }
  });
});
