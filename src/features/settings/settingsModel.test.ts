import { describe, expect, it } from "vitest";
import dangerRs from "../../../src-tauri/src/settings/danger.rs?raw";
import { translations } from "../../i18n/translations";
import { advancedProfileDefaults, NO_PROFILE_SECRETS, type ProfileSettings } from "../../lib/ipc/types";
import {
  ROWS,
  SECTIONS,
  hiddenChangedCount,
  inactiveNote,
  flagOf,
  levelOf,
  rowsFor,
  searchRows,
  settingsLevelOf,
  showFlag,
  visibleSections,
  waitingFor,
  type RowDef
} from "./settingsModel";

const tr = (k: string) => translations.turkish[k] ?? k;
const en = (k: string) => translations.english[k] ?? k;

describe("settings levels", () => {
  it("maps the stored level to a number and back", () => {
    expect(levelOf("simple")).toBe(1);
    expect(levelOf("advanced")).toBe(2);
    expect(levelOf("expert")).toBe(3);
    expect(settingsLevelOf(1)).toBe("simple");
    expect(settingsLevelOf(2)).toBe("advanced");
    expect(settingsLevelOf(3)).toBe("expert");
  });

  it("shows the yt-dlp flag from Advanced up, or while searching", () => {
    expect(showFlag(1, false)).toBe(false);
    expect(showFlag(1, true)).toBe(true);
    expect(showFlag(2, false)).toBe(true);
    expect(showFlag(3, false)).toBe(true);
  });
});

describe("sections", () => {
  it("Simple shows only the sections that have a row at that level", () => {
    expect(visibleSections(1)).toEqual([
      "general",
      "subtitles",
      "thumbnail",
      "playlists",
      "login",
      "app",
      "components",
      "profiles",
      "about"
    ]);
  });

  it("download and network have no Simple rows; Advanced shows them", () => {
    expect(visibleSections(1)).not.toContain("download");
    expect(visibleSections(1)).not.toContain("network");
    expect(visibleSections(2)).toEqual(expect.arrayContaining(["download", "network", "sponsorblock", "archive", "login"]));
  });

  it("a row keeps its section and place at every level", () => {
    const simple = rowsFor("app", 1).map(r => r.id);
    expect(rowsFor("app", 2).slice(0, simple.length).map(r => r.id)).toEqual(simple);
    expect(simple).toHaveLength(10);
    for (const row of ROWS) {
      expect(SECTIONS.find(s => s.id === row.section)?.scope).toBe(row.scope);
    }
  });

  it("the ArcFall update check is a Simple app switch right after clearing finished downloads", () => {
    const simple = rowsFor("app", 1).map(r => r.id);
    expect(simple.indexOf("checkAppUpdates")).toBe(simple.indexOf("autoClearCompleted") + 1);
    expect(ROWS.find(r => r.id === "checkAppUpdates")).toMatchObject({ kind: "switch", field: "checkAppUpdates" });
    expect(translations.turkish["settings.row.checkAppUpdates.title"]).toBe("ArcFall güncellemelerini denetle");
    expect(translations.english["settings.row.checkAppUpdates.title"]).toBe("Check for ArcFall updates");
  });

  it("File name is a Simple profile row of the section list, sent with -o; Folder split is gone", () => {
    expect(ROWS.find(r => r.id === "fileName")).toMatchObject({ section: "general", level: 1, scope: "profile", kind: "template", field: "fileName", flag: "-o" });
    expect(ROWS.find(r => r.id === "folderSplit")).toBeUndefined();
  });

  it("the decoration settings sit under the main switch, at the Advanced level", () => {
    const DECOR = ["decorSnowfall", "decorTurukSnow", "decorUrlSnow", "decorSpecialDays", "decorMoments", "decorDoneSpark"];
    const simple = rowsFor("app", 1).map(r => r.id);
    expect(simple.filter(id => DECOR.includes(id))).toEqual([]);
    const adv = rowsFor("app", 2).map(r => r.id);
    const at = adv.indexOf("decorations");
    expect(adv.slice(at, at + 7)).toEqual(["decorations", ...DECOR]);
    expect(simple.slice(-2)).toEqual(["reduceMotion", "decorations"]);
    for (const id of DECOR) expect(ROWS.find(r => r.id === id)!.needs![0]).toBe("decorations");
    // The moments are special days' moments: that row also waits for "Special days".
    expect(ROWS.find(r => r.id === "decorMoments")!.needs).toEqual(["decorations", "decorSpecialDays"]);
    expect(ROWS.find(r => r.id === "decorUrlSnow")!.options!.map(o => o.value)).toEqual(["melt", "still", "off"]);
  });

  it("a row under a switch says which switch it waits for: the outermost that is off", () => {
    const moments = ROWS.find(r => r.id === "decorMoments")!;
    expect(waitingFor(moments, { decorations: false, decorSpecialDays: false })).toBe("decorations");
    expect(waitingFor(moments, { decorations: true, decorSpecialDays: false })).toBe("decorSpecialDays");
    expect(waitingFor(moments, { decorations: true, decorSpecialDays: true })).toBeNull();
    expect(waitingFor(ROWS.find(r => r.id === "decorations")!, { decorations: false })).toBeNull();
    for (const f of ["decorations", "decorSpecialDays"]) {
      expect(en(`settings.needs.${f}`)).not.toBe(`settings.needs.${f}`);
      expect(tr(`settings.needs.${f}`)).not.toBe(`settings.needs.${f}`);
    }
  });

  it("a changed decoration row that waits for its switch does not count as hidden", () => {
    const defaults = { decorations: true, decorSpecialDays: true, decorTurukSnow: true, decorMoments: true };
    expect(hiddenChangedCount("app", 1, { ...defaults, decorTurukSnow: false }, defaults)).toEqual({ count: 1, level: 2 });
    expect(hiddenChangedCount("app", 1, { ...defaults, decorations: false, decorTurukSnow: false }, defaults).count).toBe(0);
    expect(hiddenChangedCount("app", 1, { ...defaults, decorSpecialDays: false, decorMoments: false }, defaults).count).toBe(1);
  });

  it("every row's title, description and option labels exist in both languages", () => {
    for (const r of ROWS) {
      for (const k of [r.titleKey, r.descKey, ...(r.options ?? []).map(o => o.labelKey)]) {
        expect(translations.english[k], `english ${k}`).toBeDefined();
        expect(translations.turkish[k], `turkish ${k}`).toBeDefined();
      }
    }
  });

  it("row ids are unique", () => {
    expect(new Set(ROWS.map(r => r.id)).size).toBe(ROWS.length);
  });
});

describe("search", () => {
  it("finds rows by their Turkish title, ignoring case the Turkish way", () => {
    const ids = searchRows("ALTYAZI", 1, tr).map(r => r.row.id);
    expect(ids).toEqual(expect.arrayContaining(["writeSubs", "subLangs"]));
  });

  it("finds a row by its yt-dlp flag and says which level it needs", () => {
    const hit = searchRows("--update-to", 1, en).find(r => r.row.id === "updateChannel");
    expect(hit?.needsLevel).toBe(2);
    expect(searchRows("--sub-langs", 1, en).find(r => r.row.id === "subLangs")?.needsLevel).toBeNull();
  });

  it("an empty or blank query finds nothing", () => {
    expect(searchRows("", 1, en)).toEqual([]);
    expect(searchRows("  ", 1, en)).toEqual([]);
  });
});

describe("hidden changed values", () => {
  it("rows marked soon never count", () => {
    expect(hiddenChangedCount("components", 1, {}, {})).toEqual({ count: 0, level: null });
  });

  it("a working row above the level counts when its value differs from the default", () => {
    const row: RowDef = {
      id: "testRow",
      section: "components",
      level: 2,
      scope: "app",
      kind: "switch",
      titleKey: "x",
      descKey: "y",
      field: "testField"
    };
    ROWS.push(row);
    try {
      expect(hiddenChangedCount("components", 1, { testField: true }, { testField: false })).toEqual({
        count: 1,
        level: 2
      });
      expect(hiddenChangedCount("components", 1, { testField: false }, { testField: false })).toEqual({
        count: 0,
        level: null
      });
      // Shown at this level: not hidden.
      expect(hiddenChangedCount("components", 2, { testField: true }, { testField: false }).count).toBe(0);
    } finally {
      ROWS.pop();
    }
  });

  it("a saved secret above the level counts as changed", () => {
    const secrets = { ...NO_PROFILE_SECRETS, username: "saved" as const, password: "unreadable" as const };
    // Login at Advanced: the Expert user name and password are hidden and both stored.
    expect(hiddenChangedCount("login", 2, {}, {}, secrets)).toEqual({ count: 2, level: 3 });
    expect(hiddenChangedCount("login", 3, {}, {}, secrets).count).toBe(0);
    expect(hiddenChangedCount("login", 2, {}, {}, NO_PROFILE_SECRETS).count).toBe(0);
  });
});

const ADVANCED_ROWS: [string, string][] = [
  ["audioQuality", "--audio-quality"],
  ["audioLanguage", "-f"],
  ["remuxVideo", "--remux-video"],
  ["recodeVideo", "--recode-video"],
  ["restrictFilenames", "--restrict-filenames"],
  ["overwrite", "--force-overwrites"],
  ["autoSubs", "--write-auto-subs"],
  ["convertSubs", "--convert-subs"],
  ["embedChapters", "--embed-chapters"],
  ["splitChapters", "--split-chapters"],
  ["writeThumbnail", "--write-thumbnail"],
  ["writeDescription", "--write-description"],
  ["cookieFile", "--cookies"],
  ["rateLimit", "--limit-rate"],
  ["retries", "--retries"],
  ["concurrentFragments", "--concurrent-fragments"],
  ["sponsorBlockRemove", "--sponsorblock-remove"],
  ["sponsorBlockMark", "--sponsorblock-mark"],
  ["useArchive", "--download-archive"],
  ["archiveFile", "--download-archive"]
];

describe("advanced rows", () => {
  it("advanced_rows_have_fields_and_flags", () => {
    expect(ADVANCED_ROWS).toHaveLength(20);
    for (const [id, flag] of ADVANCED_ROWS) {
      const r = ROWS.find(x => x.id === id);
      expect(r, id).toBeDefined();
      expect([r!.field, r!.level, r!.soon ?? false, r!.flag, r!.scope]).toEqual([id, 2, false, flag, "profile"]);
    }
    const kinds = Object.fromEntries(ROWS.map(r => [r.id, r.kind]));
    expect([kinds.videoPassword, kinds.cookieFile, kinds.archiveFile, kinds.sponsorBlockMark]).toEqual([
      "secret",
      "file",
      "file",
      "multiselect"
    ]);
  });

  it("the SponsorBlock switch names no single yt-dlp option", () => {
    // It turns on the two lists below, which carry the real flags.
    const r = ROWS.find(x => x.id === "sponsorBlock")!;
    expect([r.field, r.level, r.flag]).toEqual(["sponsorBlock", 2, undefined]);
  });

  it("playlist_rows_are_soon", () => {
    for (const [id, flag] of [
      ["playlistReverse", "--playlist-reverse"],
      ["ignoreErrors", "--ignore-errors"],
      ["breakOnExisting", "--break-on-existing"]
    ]) {
      const r = ROWS.find(x => x.id === id);
      expect([r?.section, r?.level, r?.soon, r?.flag, r?.field]).toEqual(["playlists", 2, true, flag, undefined]);
    }
  });

  it("tv_row_sits_under_quality", () => {
    const ids = rowsFor("general", 1).map(r => r.id);
    expect(ids[ids.indexOf("quality") + 1]).toBe("tvPlayable");
    const r = ROWS.find(x => x.id === "tvPlayable");
    expect([r?.section, r?.level, r?.kind, r?.field, r?.flag]).toEqual(["general", 1, "switch", "tvPlayable", "-f"]);
  });

  it("tv_inactive_note_table", () => {
    const base: ProfileSettings = {
      outputDir: null,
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
    const s = (over: Partial<ProfileSettings>) => ({ ...base, ...over });
    expect(inactiveNote("tvPlayable", base)).toBeNull();
    expect(inactiveNote("tvPlayable", s({ audioOnly: true, recodeVideo: "mp4" }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("tvPlayable", s({ recodeVideo: "mp4", remuxVideo: "mkv" }))).toBe("settings.inactive.recodeWins");
    expect(inactiveNote("tvPlayable", s({ remuxVideo: "mkv", quality: "bestvideo" }))).toBe("settings.inactive.remuxWins");
    expect(inactiveNote("tvPlayable", s({ remuxVideo: "mp4" }))).toBeNull();
    expect(inactiveNote("tvPlayable", s({ quality: "bestvideo" }))).toBe("settings.inactive.qualityPreset");
    expect(inactiveNote("tvPlayable", s({ quality: "best" }))).toBeNull();
    expect(inactiveNote("tvPlayable", s({ quality: "2160p" }))).toBeNull();
    expect(inactiveNote("tvPlayable", s({ quality: "bestvideo+bestaudio/best" }))).toBeNull();
    // Rust trims the quality before it decides (args_builder tv_applies).
    expect(inactiveNote("tvPlayable", s({ quality: " 1080p " }))).toBeNull();
    expect(inactiveNote("tvPlayable", s({ quality: "best\n" }))).toBeNull();
  });

  it("inactive_note_table", () => {
    const base: ProfileSettings = {
      outputDir: null,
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
    const s = (over: Partial<ProfileSettings>) => ({ ...base, ...over });
    expect(inactiveNote("remuxVideo", s({ audioOnly: true }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("recodeVideo", s({ audioOnly: true }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("remuxVideo", s({ recodeVideo: "mp4" }))).toBe("settings.inactive.recodeWins");
    expect(inactiveNote("remuxVideo", base)).toBeNull();
    expect(inactiveNote("audioQuality", base)).toBe("settings.inactive.audioOnly");
    expect(inactiveNote("audioQuality", s({ audioOnly: true }))).toBeNull();
    expect(inactiveNote("audioLanguage", s({ quality: "best" }))).toBe("settings.inactive.qualityPreset");
    expect(inactiveNote("audioLanguage", s({ quality: "bestvideo" }))).toBe("settings.inactive.qualityPreset");
    expect(inactiveNote("audioLanguage", s({ quality: "best", audioOnly: true }))).toBeNull();
    expect(inactiveNote("audioLanguage", s({ quality: "bestvideo+bestaudio/best" }))).toBeNull();
    expect(inactiveNote("audioLanguage", s({ quality: "720p" }))).toBeNull();
    expect(inactiveNote("autoSubs", base)).toBe("settings.inactive.needSubtitles");
    expect(inactiveNote("autoSubs", s({ embedSubs: true }))).toBeNull();
    // yt-dlp embeds subtitles only in videos: with Audio only, embedding alone fetches none.
    expect(inactiveNote("embedSubs", s({ embedSubs: true, audioOnly: true }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("embedSubs", s({ embedSubs: true }))).toBeNull();
    expect(inactiveNote("autoSubs", s({ embedSubs: true, audioOnly: true }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("subLangs", s({ embedSubs: true, audioOnly: true }))).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("autoSubs", s({ embedSubs: true, writeSubs: true, audioOnly: true }))).toBeNull();
    expect(inactiveNote("subLangs", base)).toBe("settings.inactive.needSubtitles");
    expect(inactiveNote("subLangs", s({ writeSubs: true }))).toBeNull();
    expect(inactiveNote("convertSubs", s({ embedSubs: true }))).toBe("settings.inactive.needWriteSubs");
    expect(inactiveNote("convertSubs", s({ writeSubs: true }))).toBeNull();
    expect(inactiveNote("sponsorBlockRemove", base)).toBe("settings.inactive.needSponsorBlock");
    expect(inactiveNote("sponsorBlockMark", s({ sponsorBlock: true }))).toBeNull();
    // On, but both lists empty: yt-dlp gets nothing.
    expect(inactiveNote("sponsorBlock", s({ sponsorBlock: true, sponsorBlockRemove: [], sponsorBlockMark: [] }))).toBe(
      "settings.inactive.noSponsorCategories"
    );
    expect(inactiveNote("sponsorBlock", s({ sponsorBlock: true, sponsorBlockRemove: [], sponsorBlockMark: ["intro"] }))).toBeNull();
    expect(inactiveNote("sponsorBlock", s({ sponsorBlock: false, sponsorBlockRemove: [], sponsorBlockMark: [] }))).toBeNull();
    expect(inactiveNote("archiveFile", base)).toBe("settings.inactive.needArchive");
    expect(inactiveNote("archiveFile", s({ useArchive: true }))).toBeNull();
    expect(inactiveNote("proxy", base)).toBeNull();
    // args_builder drops --embed-thumbnail for a webm recode and for wav.
    expect(inactiveNote("embedThumbnail", s({ recodeVideo: "webm" }))).toBe("settings.inactive.noCoverInFormat");
    expect(inactiveNote("embedThumbnail", s({ audioOnly: true, audioFormat: "wav" }))).toBe("settings.inactive.noCoverInFormat");
    expect(inactiveNote("embedThumbnail", s({ audioOnly: true, recodeVideo: "webm" }))).toBeNull();
    expect(inactiveNote("embedThumbnail", s({ recodeVideo: "mkv" }))).toBeNull();
  });

  it("the chapters row shows the flag args_builder sends", () => {
    // flagOf reads only the two chapter fields.
    const base = { ...advancedProfileDefaults, embedMetadata: true } as unknown as ProfileSettings;
    const chapters = ROWS.find(x => x.id === "embedChapters")!;
    expect(flagOf(chapters, { ...base, embedChapters: false })).toBe("--no-embed-chapters");
    expect(flagOf(chapters, { ...base, embedChapters: true })).toBe("--embed-chapters");
    expect(flagOf(chapters, { ...base, embedMetadata: false, embedChapters: false })).toBe("--embed-chapters");
    const other = ROWS.find(x => x.id === "proxy")!;
    expect(flagOf(other, base)).toBe("--proxy");
  });

  it("hidden_count_counts_changed_category_list", () => {
    const d = { ...advancedProfileDefaults } as Record<string, unknown>;
    expect(hiddenChangedCount("sponsorblock", 1, { ...d, sponsorBlockMark: ["intro"] }, d)).toEqual({ count: 1, level: 2 });
    expect(hiddenChangedCount("sponsorblock", 1, { ...d, sponsorBlockRemove: ["sponsor"] }, d)).toEqual({ count: 0, level: null });
    expect(hiddenChangedCount("login", 1, { ...d, cookieFile: "C:\\c.txt" }, d)).toEqual({ count: 1, level: 2 });
  });
});

describe("browser cookie rows", () => {
  const base = { ...advancedProfileDefaults } as unknown as ProfileSettings;
  const s = (over: Partial<ProfileSettings>) => ({ ...base, ...over });
  it("the browser row works now, and a switch row follows it, both Simple", () => {
    const i = ROWS.findIndex(r => r.id === "browserCookies");
    const browser = ROWS[i];
    const on = ROWS[i + 1];
    expect([browser.field, browser.level, browser.soon ?? false, browser.flag, browser.kind]).toEqual([
      "cookiesBrowser",
      1,
      false,
      "--cookies-from-browser",
      "select"
    ]);
    expect(browser.options?.map(o => o.value)).toEqual(["none", "firefox", "chrome", "edge", "brave", "opera", "vivaldi"]);
    expect([on.id, on.field, on.level, on.kind, on.section]).toEqual(["browserCookiesOn", "cookiesFromBrowser", 1, "switch", "login"]);
  });

  it("the switch says to choose a browser first; the cookie file says browser cookies win", () => {
    expect(inactiveNote("browserCookiesOn", base)).toBe("settings.inactive.chooseBrowser");
    expect(inactiveNote("browserCookiesOn", s({ cookiesBrowser: "firefox" }))).toBeNull();
    expect(inactiveNote("cookieFile", s({ cookiesBrowser: "firefox", cookiesFromBrowser: true }))).toBe(
      "settings.inactive.browserCookiesWin"
    );
    expect(inactiveNote("cookieFile", s({ cookiesBrowser: "firefox", cookiesFromBrowser: false }))).toBeNull();
  });

  it("changed cookie values at Simple are not hidden", () => {
    const d = { ...advancedProfileDefaults } as Record<string, unknown>;
    expect(hiddenChangedCount("login", 1, { ...d, cookiesBrowser: "firefox", cookiesFromBrowser: true }, d)).toEqual({ count: 0, level: null });
  });
});

describe("secret rows (3b-1)", () => {
  it("secret_rows_write_through_their_own_command", () => {
    const SECRET: [string, string, number, string, string][] = [
      ["videoPassword", "login", 2, "videoPassword", "--video-password"],
      ["username", "login", 3, "username", "--username"],
      ["password", "login", 3, "password", "--password"],
      ["proxy", "network", 2, "proxy", "--proxy"]
    ];
    for (const [id, section, level, secret, flag] of SECRET) {
      const r = ROWS.find(x => x.id === id);
      // No `field`: these values are not in the profile the UI gets, so a patch never names them.
      expect([r?.section, r?.level, r?.kind, r?.secret, r?.flag, r?.field, r?.scope], id).toEqual([
        section,
        level,
        "secret",
        secret,
        flag,
        undefined,
        "profile"
      ]);
      expect(id in advancedProfileDefaults, id).toBe(false);
    }
    expect(rowsFor("login", 3).map(r => r.id)).toEqual(
      expect.arrayContaining(["videoPassword", "username", "password", "cookieFile"])
    );
    expect(rowsFor("login", 2).map(r => r.id)).not.toContain("username");
  });
});

describe("expert rows (3a)", () => {
  const EXPERT: [string, string, string, string, string[] | null][] = [
    ["general", "formatSort", "text", "--format-sort", null],
    ["general", "mtime", "switch", "--mtime", null],
    ["subtitles", "sleepSubtitles", "select", "--sleep-subtitles", ["0", "1", "3", "5", "10"]],
    ["thumbnail", "writeInfoJson", "switch", "--write-info-json", null],
    ["thumbnail", "fixup", "select", "--fixup", ["detectOrWarn", "warn", "never", "force"]],
    ["download", "noPart", "switch", "--no-part", null],
    ["download", "keepFragments", "switch", "--keep-fragments", null],
    ["download", "abortOnUnavailableFragment", "switch", "--abort-on-unavailable-fragments", null],
    ["sponsorblock", "sponsorBlockApi", "text", "--sponsorblock-api", null],
    ["network", "ipVersion", "select", "--force-ipv4", ["any", "v4", "v6"]],
    ["network", "userAgent", "text", "--user-agent", null],
    ["network", "sleepRequests", "select", "--sleep-requests", ["0", "1", "2", "5"]],
    ["expert", "verbose", "switch", "--verbose", null]
  ];

  it("expert_rows_exist_at_level_3", () => {
    for (const [section, id, kind, flag, options] of EXPERT) {
      const r = ROWS.find(x => x.id === id);
      expect([r?.section, r?.level, r?.kind, r?.flag, r?.field, r?.scope, r?.soon ?? false], id).toEqual([
        section,
        3,
        kind,
        flag,
        id,
        "profile",
        false
      ]);
      if (options) expect(r?.options?.map(o => o.value), id).toEqual(options);
      // A field the Rust model and the TS schema both know.
      expect(id in advancedProfileDefaults, id).toBe(true);
    }
    const concat = ROWS.find(x => x.id === "concatPlaylist");
    expect([concat?.section, concat?.level, concat?.soon, concat?.flag, concat?.field]).toEqual([
      "playlists",
      3,
      true,
      "--concat-playlist",
      undefined
    ]);
  });

  it("expert_section_visible_only_at_expert", () => {
    expect(visibleSections(2)).not.toContain("expert");
    expect(visibleSections(3)).toContain("expert");
    expect(rowsFor("network", 2).map(r => r.id)).toEqual(["proxy"]);
  });

  it("hidden_count_counts_expert_changes", () => {
    const defaults = { ...advancedProfileDefaults } as Record<string, unknown>;
    expect(hiddenChangedCount("expert", 2, { ...defaults, verbose: true }, defaults)).toEqual({ count: 1, level: 3 });
    expect(hiddenChangedCount("network", 2, { ...defaults, userAgent: "UA/1", ipVersion: "v6" }, defaults)).toEqual({
      count: 2,
      level: 3
    });
    expect(hiddenChangedCount("expert", 3, { ...defaults, verbose: true }, defaults)).toEqual({ count: 0, level: null });
  });

  it("search_finds_expert_flag", () => {
    const hits = searchRows("--no-part", 2, en);
    expect(hits.map(h => [h.row.id, h.needsLevel])).toEqual([["noPart", 3]]);
  });

  it("inactive notes and flags follow the values", () => {
    const s = { ...(advancedProfileDefaults as unknown as ProfileSettings) };
    expect(inactiveNote("sleepSubtitles", s)).toBe("settings.inactive.needSubtitles");
    expect(inactiveNote("sleepSubtitles", { ...s, writeSubs: true })).toBeNull();
    // Embedding is on but cannot apply to audio: say why, not "turn one on".
    expect(inactiveNote("sleepSubtitles", { ...s, embedSubs: true, audioOnly: true })).toBe("settings.inactive.videoOnly");
    expect(inactiveNote("sponsorBlockApi", s)).toBe("settings.inactive.needSponsorBlock");
    expect(inactiveNote("sponsorBlockApi", { ...s, sponsorBlock: true })).toBeNull();
    const ip = ROWS.find(r => r.id === "ipVersion")!;
    expect(flagOf(ip, { ...s, ipVersion: "v6" })).toBe("--force-ipv6");
    expect(flagOf(ip, s)).toBe("--force-ipv4");
  });

  it("the required descriptions say what the spec asks", () => {
    expect(en("settings.row.noPart.desc")).toMatch(/not deleted/);
    expect(tr("settings.row.noPart.desc")).toMatch(/silinmez/);
    expect(en("settings.row.verbose.desc")).toMatch(/terminal view/);
    expect(en("settings.row.writeInfoJson.desc")).toMatch(/\.info\.json/);
    expect(en("settings.row.formatSort.desc")).toContain("res,vcodec:h264,+size");
    expect(tr("settings.row.formatSort.desc")).toContain("res,vcodec:h264,+size");
    expect(en("settings.row.sponsorBlockApi.desc")).toMatch(/never exported/);
    expect(tr("settings.row.sponsorBlockApi.desc")).toMatch(/dışa aktarılmaz/);
  });
});

describe("translations", () => {
  const keys = [
    ...SECTIONS.flatMap(s => [s.titleKey, s.descKey]),
    ...ROWS.flatMap(r => [r.titleKey, r.descKey, ...(r.options ?? []).map(o => o.labelKey)]),
    "settings.inactive.videoOnly",
    "settings.inactive.recodeWins",
    "settings.inactive.audioOnly",
    "settings.inactive.qualityPreset",
    "settings.inactive.needSubtitles",
    "settings.inactive.needWriteSubs",
    "settings.inactive.needSponsorBlock",
    "settings.inactive.needArchive",
    "settings.inactive.noCoverInFormat",
    "gridView.status.archived"
  ];

  it("every section and row text exists in Turkish and English", () => {
    const missing = keys.filter(k => !(k in translations.turkish) || !(k in translations.english));
    expect(missing).toEqual([]);
  });

  it("smart_mode_switch_and_rules_rows", () => {
    const smart = ROWS.find(r => r.id === "smartMode");
    expect([smart?.section, smart?.level, smart?.kind, smart?.field, smart?.soon ?? false, smart?.scope]).toEqual([
      "profiles",
      2,
      "switch",
      "smartMode",
      false,
      "app"
    ]);
    const rules = ROWS.find(r => r.id === "urlRules");
    expect([rules?.section, rules?.level, rules?.kind]).toEqual(["profiles", 2, "custom"]);
    expect(rowsFor("profiles", 1).some(r => r.id === "urlRules")).toBe(false);
  });
});

describe("dangerous rows (3b-2)", () => {
  // id, section, kind, flag, dangerField, field, danger
  const DANGER: [string, string, string, string | undefined, string | undefined, string | undefined, boolean][] = [
    ["noCheckCertificates", "network", "switch", "--no-check-certificates", "noCheckCertificates", undefined, true],
    ["execBefore", "scripts", "text", "--exec", "execBefore", undefined, true],
    ["execAfter", "scripts", "text", "--exec", "execAfter", undefined, true],
    ["rawArgs", "expert", "text", undefined, "rawArgs", undefined, true],
    ["extractorArgs", "expert", "text", "--extractor-args", undefined, "extractorArgs", false],
    ["postprocessorArgs", "expert", "text", "--postprocessor-args", "postprocessorArgs", undefined, true]
  ];

  it("dangerous_rows_are_expert_and_write_through_their_own_command", () => {
    for (const [id, section, kind, flag, dangerField, field, danger] of DANGER) {
      const r = ROWS.find(x => x.id === id);
      expect(
        [r?.section, r?.level, r?.kind, r?.flag, r?.dangerField, r?.field, r?.danger ?? false, r?.soon ?? false, r?.scope],
        id
      ).toEqual([section, 3, kind, flag, dangerField, field, danger, false, "profile"]);
      // A field the Rust model and the TS schema both know.
      expect(id in advancedProfileDefaults, id).toBe(true);
    }
    const headers = ROWS.find(x => x.id === "headers");
    expect([headers?.section, headers?.level, headers?.kind, headers?.secret, headers?.flag, headers?.multiline, headers?.danger ?? false]).toEqual([
      "network",
      3,
      "secret",
      "headers",
      "--add-headers",
      true,
      false
    ]);
  });

  it("scripts_section_only_at_expert", () => {
    expect(visibleSections(2)).not.toContain("scripts");
    expect(visibleSections(3)).toContain("scripts");
    expect(rowsFor("scripts", 3).map(r => r.id)).toEqual(["execBefore", "execAfter"]);
  });

  it("hidden_count_counts_dangerous_values_and_headers", () => {
    const defaults = { ...advancedProfileDefaults } as Record<string, unknown>;
    expect(hiddenChangedCount("scripts", 2, { ...defaults, execAfter: "echo {}" }, defaults)).toEqual({ count: 1, level: 3 });
    expect(hiddenChangedCount("network", 2, { ...defaults, noCheckCertificates: true }, defaults)).toEqual({ count: 1, level: 3 });
    expect(hiddenChangedCount("network", 2, defaults, defaults, { ...NO_PROFILE_SECRETS, headers: "saved" })).toEqual({
      count: 1,
      level: 3
    });
  });

  it("script_descriptions_say_shell_path_and_wait", () => {
    for (const id of ["execBefore", "execAfter"]) {
      expect(tr(`settings.row.${id}.desc`), id).toMatch(/cmd/);
      expect(tr(`settings.row.${id}.desc`), id).toContain("{}");
      expect(en(`settings.row.${id}.desc`), id).toMatch(/cmd/);
      expect(en(`settings.row.${id}.desc`), id).toContain("{}");
    }
    expect(en("settings.row.execAfter.desc")).toMatch(/not finished until/);
    expect(tr("settings.row.execAfter.desc")).toMatch(/bitmiş sayılmaz/);
  });

  it("the dangerous rows are exactly Rust's DangerField::ALL", () => {
    // The keys of DangerField::key() in settings/danger.rs: a field only one side knows would
    // either never be confirmed or never be shown.
    const keyFn = dangerRs.slice(dangerRs.indexOf("pub fn key(self)"), dangerRs.indexOf("pub fn from_key"));
    const rustKeys = [...keyFn.matchAll(/=> "(\w+)"/g)].map(m => m[1]).sort();
    expect(rustKeys).toHaveLength(5);
    const rowKeys = ROWS.flatMap(r => (r.dangerField ? [r.dangerField] : [])).sort();
    expect(rowKeys).toEqual(rustKeys);
  });
});
