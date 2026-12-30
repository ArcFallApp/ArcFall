import { describe, expect, it } from "vitest";
import {
  advancedProfileDefaults,
  formatsAnswerSchema,
  restartWithFormatRequestSchema,
  importPreviewSchema,
  dangerOutcomeSchema,
  importConfirmRequestSchema,
  setProfileDangerRequestSchema,
  profilePatchSchema,
  profileSchema,
  customTemplatePreviewSchema,
  restartWithBrowserCookiesRequestSchema,
  restartWithBrowserCookiesResponseSchema,
  settingsViewSchema,
  sectionsChoiceSchema,
  startDownloadRequestSchema,
  urlRuleMatchSchema
} from "./types";

// Shaped like Rust's `settings_get` output (commands/settings_commands.rs SettingsView).
const profileSettings = {
  outputDir: "C:\\Users\\me\\Downloads\\ArcFall",
  fileName: [{ kind: "field", field: "title" }],
  audioOnly: false,
  quality: "1080p",
  audioFormat: "mp3",
  writeSubs: false,
  subLangs: "tr,en",
  embedSubs: false,
  embedThumbnail: false,
  embedMetadata: true,
  ...advancedProfileDefaults
};
const app = {
  language: "english",
  maxConcurrent: 3,
  closeToTray: false,
  osNotifications: true,
  autoClearCompleted: false,
  decorations: true,
  reduceMotion: false,
  keepYtdlpUpdated: true,
  checkAppUpdates: true,
  settingsLevel: "simple",
  smartMode: false,
  askFormatAlways: false,
  askPartsAlways: false,
  decorSnowfall: true,
  decorTurukSnow: true,
  decorUrlSnow: "melt",
  decorSpecialDays: true,
  decorMoments: true,
  decorDoneSpark: true
};
const rule = { id: "r1", label: "", pattern: "soundcloud.com", kind: "contains", profileId: "b1", enabled: true };
const view = {
  version: 1,
  activeProfileId: "default",
  profiles: [
    { id: "default", name: "Default", settings: profileSettings },
    { id: "b1", name: "Müzik", settings: { ...profileSettings, outputDir: null, audioOnly: true, audioFormat: "flac" } }
  ],
  app,
  urlRules: [rule],
  defaults: { profile: { ...profileSettings, outputDir: null }, app },
  secrets: {
    b1: {
      videoPassword: "saved",
      password: "unreadable",
      username: "saved",
      usernameText: "ali",
      proxy: "saved",
      proxyDisplay: "http://●●●@h:1",
      headers: "saved"
    }
  },
  secretsLost: false
};

describe("settings schemas", () => {
  it("profiles carry the file name as a list of fields and separators", () => {
    const named = {
      ...profileSettings,
      fileName: [
        { kind: "field", field: "uploader", mods: { folder: true } },
        { kind: "field", field: "title", mods: { maxLength: 80, sanitize: true } },
        { kind: "sep", sep: "bracketOpen" },
        { kind: "field", field: "upload_date", mods: { dateFormat: "month-d-y" } },
        { kind: "sep", sep: "bracketClose" }
      ]
    };
    expect(settingsViewSchema.safeParse({ ...view, profiles: [{ id: "default", name: "Default", settings: named }] }).success).toBe(true);
    expect(profilePatchSchema.safeParse({ fileName: [{ kind: "field", field: "id" }] }).success).toBe(true);
    expect(profilePatchSchema.safeParse({ fileName: [{ kind: "nope" }] }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ fileName: [{ kind: "sep", sep: "tab" }] }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ fileName: [{ kind: "field", field: "title", mods: { dateFormat: "ym" } }] }).success).toBe(false);
  });

  it("app settings carry the ArcFall update check switch", () => {
    const parsed = settingsViewSchema.parse({ ...view, app: { ...app, checkAppUpdates: false } });
    expect(parsed.app.checkAppUpdates).toBe(false);
  });

  it("accepts a profile with and without customTemplate", () => {
    expect(profileSchema.parse({ id: "a", name: "A", settings: profileSettings }).settings.customTemplate).toBeUndefined();
    expect(profileSchema.parse({ id: "a", name: "A", settings: { ...profileSettings, customTemplate: null } }).settings.customTemplate).toBeNull();
    expect(profileSchema.parse({ id: "a", name: "A", settings: { ...profileSettings, customTemplate: "%(id)s" } }).settings.customTemplate).toBe("%(id)s");
    expect(profilePatchSchema.parse({ customTemplate: null })).toEqual({ customTemplate: null });
    expect(profilePatchSchema.parse({ customTemplate: "%(id)s" })).toEqual({ customTemplate: "%(id)s" });
  });

  it("parses a preview answer", () => {
    expect(customTemplatePreviewSchema.safeParse({ example: null, error: "badChar", normalized: null }).success).toBe(true);
    expect(customTemplatePreviewSchema.safeParse({ example: "x", error: null, normalized: "%(id)s" }).success).toBe(true);
    expect(customTemplatePreviewSchema.safeParse({ example: null, error: "x", normalized: null }).success).toBe(false);
  });

  it("a profile without fileName (the old shape) does not parse: Rust always sends it", () => {
    const { fileName: _, ...old } = profileSettings;
    const legacy = { ...old, templateParts: ["title"], templateSeparator: "dash", folderSplit: "none" };
    expect(settingsViewSchema.safeParse({ ...view, profiles: [{ id: "default", name: "Default", settings: legacy }] }).success).toBe(false);
  });

  it("accept what settings_get returns", () => {
    const parsed = settingsViewSchema.parse(view);
    expect(parsed.profiles[1].settings.audioFormat).toBe("flac");
    expect(parsed.defaults.profile.outputDir).toBeNull();
  });

  it("reject a missing app.maxConcurrent", () => {
    const { maxConcurrent: _drop, ...rest } = app;
    expect(settingsViewSchema.safeParse({ ...view, app: rest }).success).toBe(false);
  });

  it("accept the decoration settings and reject an unknown URL bar snow choice", () => {
    expect(settingsViewSchema.parse({ ...view, app: { ...app, decorUrlSnow: "still" } }).app.decorUrlSnow).toBe("still");
    expect(settingsViewSchema.safeParse({ ...view, app: { ...app, decorUrlSnow: "x" } }).success).toBe(false);
    const { decorDoneSpark: _drop, ...rest } = app;
    expect(settingsViewSchema.safeParse({ ...view, app: rest }).success).toBe(false);
  });

  it("reject an unknown audio format", () => {
    const bad = { ...view, profiles: [{ id: "default", name: "Default", settings: { ...profileSettings, audioFormat: "aac" } }] };
    expect(settingsViewSchema.safeParse(bad).success).toBe(false);
  });

  it("accept the advanced fields as Rust serializes them", () => {
    const advanced = {
      ...profileSettings,
      audioQuality: "320k",
      retries: "infinite",
      concurrentFragments: "4",
      cookieFile: "C:\\Users\\me\\Desktop\\cookies.txt",
      sponsorBlockMark: ["music_offtopic"]
    };
    expect(settingsViewSchema.safeParse({ ...view, profiles: [{ id: "default", name: "Default", settings: advanced }] }).success).toBe(true);
    expect(advancedProfileDefaults).toMatchObject({ embedChapters: true, retries: "10", sponsorBlockRemove: ["sponsor"], archiveFile: null });
  });

  it("accept the expert fields as Rust serializes them, with Rust's defaults", () => {
    expect(advancedProfileDefaults).toMatchObject({
      formatSort: "",
      mtime: false,
      sleepSubtitles: "0",
      writeInfoJson: false,
      fixup: "detectOrWarn",
      noPart: false,
      keepFragments: false,
      abortOnUnavailableFragment: false,
      sponsorBlockApi: "",
      ipVersion: "any",
      userAgent: "",
      sleepRequests: "0",
      verbose: false
    });
    const expert = { ...profileSettings, sleepSubtitles: "10", fixup: "force", ipVersion: "v6", sleepRequests: "5", verbose: true };
    expect(settingsViewSchema.safeParse({ ...view, profiles: [{ id: "default", name: "Default", settings: expert }] }).success).toBe(true);
    expect(profilePatchSchema.safeParse({ fixup: "detect_or_warn" }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ ipVersion: "4" }).success).toBe(false);
    expect(profilePatchSchema.parse({ userAgent: "UA/1", noPart: true })).toEqual({ userAgent: "UA/1", noPart: true });
  });

  it("secrets come only as states; a patch never carries them", () => {
    const parsed = settingsViewSchema.parse(view);
    expect(parsed.secrets.b1).toMatchObject({ videoPassword: "saved", password: "unreadable", usernameText: "ali" });
    expect("videoPassword" in parsed.profiles[0].settings || "proxy" in parsed.profiles[0].settings).toBe(false);
    expect(profilePatchSchema.parse({ videoPassword: "x", proxy: "http://h:1", username: "u", password: "p", mtime: true })).toEqual({ mtime: true });
    const bad = { ...view, secrets: { b1: { ...view.secrets.b1, password: "maybe" } } };
    expect(settingsViewSchema.safeParse(bad).success).toBe(false);
  });

  it("dangerous values (3b-2): Rust's defaults, never in a patch, written with their own request", () => {
    expect(advancedProfileDefaults).toMatchObject({
      noCheckCertificates: false,
      execBefore: "",
      execAfter: "",
      rawArgs: "",
      extractorArgs: "",
      postprocessorArgs: ""
    });
    const patch = { noCheckCertificates: true, execBefore: "a", execAfter: "b", rawArgs: "--x", postprocessorArgs: "FFmpeg:-y", extractorArgs: "youtube:a=b" };
    expect(profilePatchSchema.parse(patch)).toEqual({ extractorArgs: "youtube:a=b" });
    expect(setProfileDangerRequestSchema.parse({ id: "p", field: "execAfter", value: "echo {}" }).field).toBe("execAfter");
    expect(setProfileDangerRequestSchema.safeParse({ id: "p", field: "extractorArgs", value: "x" }).success).toBe(false);
    expect(dangerOutcomeSchema.parse({ outcome: "cancelled" })).toEqual({ outcome: "cancelled" });
    expect(dangerOutcomeSchema.parse({ outcome: "saved", view }).outcome).toBe("saved");
    expect(importConfirmRequestSchema.parse({ token: "t", picks: [{ profile: 0, field: "rawArgs" }] }).picks).toHaveLength(1);
    expect(importConfirmRequestSchema.safeParse({ token: "t", picks: [{ profile: -1, field: "rawArgs" }] }).success).toBe(false);
  });

  it("a patch never carries file paths", () => {
    const parsed = profilePatchSchema.parse({ cookieFile: "C:\\x.txt", archiveFile: "C:\\a.txt", overwrite: true });
    expect(parsed).toEqual({ overwrite: true });
  });

  it("accept the browser cookie fields with their defaults", () => {
    expect(advancedProfileDefaults).toMatchObject({ cookiesBrowser: "none", cookiesFromBrowser: false });
    const on = { ...profileSettings, cookiesBrowser: "firefox", cookiesFromBrowser: true };
    const parsed = settingsViewSchema.parse({ ...view, profiles: [{ id: "default", name: "Default", settings: on }] });
    expect(parsed.profiles[0].settings.cookiesBrowser).toBe("firefox");
  });

  it("a patch rejects an unknown cookie browser", () => {
    expect(profilePatchSchema.safeParse({ cookiesBrowser: "safari" }).success).toBe(false);
    expect(profilePatchSchema.parse({ cookiesBrowser: "edge", cookiesFromBrowser: true })).toEqual({ cookiesBrowser: "edge", cookiesFromBrowser: true });
  });

  it("accept an import preview", () => {
    const preview = {
      token: "t",
      profiles: [
        {
          name: "Müzik",
          finalName: "Müzik (2)",
          droppedFields: 1,
          danger: [
            { field: "noCheckCertificates", value: true },
            { field: "execAfter", value: "calc {}" }
          ]
        }
      ],
      skipped: 2,
      rules: 3,
      rulesWithoutProfile: 1,
      rulesSkipped: 0
    };
    expect(importPreviewSchema.parse(preview)).toEqual(preview);
  });

  it("accept Smart Mode's switch and rules", () => {
    const parsed = settingsViewSchema.parse({ ...view, app: { ...app, smartMode: true } });
    expect(parsed.app.smartMode).toBe(true);
    expect(parsed.urlRules).toEqual([rule]);
  });

  it("reject a rule of an unknown kind", () => {
    expect(settingsViewSchema.safeParse({ ...view, urlRules: [{ ...rule, kind: "glob" }] }).success).toBe(false);
  });

  it("accept a rule match with its pattern", () => {
    const match = { ruleId: "r1", label: "", pattern: "soundcloud.com", profileId: "b1", profileName: "Müzik" };
    expect(urlRuleMatchSchema.parse(match)).toEqual(match);
  });
});

describe("startDownloadRequestSchema", () => {
  it("accepts id, url and profileId", () => {
    expect(startDownloadRequestSchema.parse({ id: "x", url: "https://e.com/v", profileId: "default" })).toEqual({
      id: "x",
      url: "https://e.com/v",
      profileId: "default"
    });
  });

  it("rejects a request without profileId", () => {
    expect(startDownloadRequestSchema.safeParse({ id: "x", url: "https://e.com/v" }).success).toBe(false);
  });

  it("does not pass the old per-download settings on", () => {
    const parsed = startDownloadRequestSchema.parse({ url: "https://e.com/v", profileId: "default", outputDir: "C:\\x", format: "mp4" });
    expect(parsed).toEqual({ url: "https://e.com/v", profileId: "default" });
  });
});

describe("restartWithBrowserCookiesResponseSchema", () => {
  it("carries the browser Rust used and the job, or no job when nothing was frozen", () => {
    expect(restartWithBrowserCookiesResponseSchema.parse({ browser: "brave", job: { id: "j1", title: null } })).toEqual({
      browser: "brave",
      job: { id: "j1", title: null }
    });
    expect(restartWithBrowserCookiesResponseSchema.parse({ browser: "firefox", job: null }).job).toBeNull();
    expect(restartWithBrowserCookiesResponseSchema.safeParse({ browser: "none", job: null }).success).toBe(false);
  });
});

describe("restartWithBrowserCookiesRequestSchema", () => {
  it("needs the job and its profile; the browser is optional", () => {
    expect(restartWithBrowserCookiesRequestSchema.parse({ id: "j1", profileId: "music" })).toEqual({ id: "j1", profileId: "music" });
    expect(restartWithBrowserCookiesRequestSchema.parse({ id: "j1", profileId: "music", browser: "firefox" }).browser).toBe("firefox");
    expect(restartWithBrowserCookiesRequestSchema.safeParse({ id: "j1" }).success).toBe(false);
  });

  it("rejects 'none' and unknown browsers", () => {
    for (const browser of ["none", "safari"]) {
      expect(restartWithBrowserCookiesRequestSchema.safeParse({ id: "j1", profileId: "p", browser }).success).toBe(false);
    }
  });
});

describe("format window schemas", () => {
  it("accept list_formats answers as Rust serializes them", () => {
    expect(formatsAnswerSchema.parse({ kind: "playlist" })).toEqual({ kind: "playlist" });
    const video = formatsAnswerSchema.parse({
      kind: "video",
      title: "T",
      uploader: null,
      thumb: null,
      durationSec: 1.5,
      formats: [
        {
          id: "251",
          ext: "webm",
          vcodec: "none",
          acodec: "opus",
          width: null,
          height: null,
          fps: null,
          tbr: 135.2,
          abr: 135.2,
          filesize: null,
          filesizeApprox: 3000,
          language: "en",
          formatNote: "medium"
        }
      ]
    });
    expect(video.kind === "video" && video.formats[0].filesizeApprox).toBe(3000);
    expect(formatsAnswerSchema.safeParse({ kind: "channel" }).success).toBe(false);
  });

  it("a video answer without chapters reads as none; with them keeps them", () => {
    const base = { kind: "video", title: null, uploader: null, thumb: null, durationSec: 60, formats: [] };
    const none = formatsAnswerSchema.parse(base);
    expect(none.kind === "video" && none.chapters).toEqual([]);
    const some = formatsAnswerSchema.parse({ ...base, chapters: [{ title: "A", startSec: 0, endSec: 10 }] });
    expect(some.kind === "video" && some.chapters).toEqual([{ title: "A", startSec: 0, endSec: 10 }]);
  });

  it("start_download takes optional parts: 1 to 50, end may be null", () => {
    const req = { url: "https://e.com/v", profileId: "default" };
    const sections = { items: [{ title: "A", start: 0, end: 10 }, { start: 20, end: null }], exact: false };
    expect(startDownloadRequestSchema.parse({ ...req, sections }).sections).toEqual(sections);
    expect(startDownloadRequestSchema.safeParse({ ...req, sections: { items: [], exact: false } }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => ({ start: i, end: i + 1 }));
    expect(sectionsChoiceSchema.safeParse({ items: many, exact: false }).success).toBe(false);
  });

  it("start_download takes an optional choice; restart_with_format needs all of it", () => {
    const choice = { formatId: "399+251", convert: false, container: "mkv", label: "1080p60 · AV1 + Opus", title: "T" };
    expect(startDownloadRequestSchema.parse({ url: "u", profileId: "p", formatChoice: choice }).formatChoice).toEqual(choice);
    expect(startDownloadRequestSchema.parse({ url: "u", profileId: "p" }).formatChoice).toBeUndefined();
    expect(startDownloadRequestSchema.parse({ url: "u", profileId: "p", dryRun: true }).dryRun).toBe(true);
    expect(startDownloadRequestSchema.safeParse({ url: "u", profileId: "p", dryRun: "yes" }).success).toBe(false);
    expect(restartWithFormatRequestSchema.safeParse({ id: "j", formatId: "18", convert: true, container: "mp4", label: "" }).success).toBe(true);
    expect(restartWithFormatRequestSchema.safeParse({ id: "j", formatId: "18" }).success).toBe(false);
  });
});
