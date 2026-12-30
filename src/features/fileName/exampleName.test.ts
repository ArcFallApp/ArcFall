import { describe, expect, it } from "vitest";
import fixtures from "./naming-fixtures.json";
import { DATE_FORMATS, exampleFileName, formatSampleDate, normalizeSections, SEP_TEXT, strftimeSample, type NamingSettings } from "./exampleName";
import type { Mods, Section } from "../../lib/ipc/types";

/** The profile defaults the fixtures leave out (Rust: ProfileSettings::default). */
const base: NamingSettings = {
  fileName: [{ kind: "field", field: "title" }],
  audioOnly: false,
  audioFormat: "mp3",
  remuxVideo: "none",
  recodeVideo: "none"
};

const s = (over: Record<string, unknown>): NamingSettings => ({ ...base, ...(over as Partial<NamingSettings>) });
const f = (field: string, mods?: Mods): Section => (mods ? { kind: "field", field, mods } : { kind: "field", field });

describe("exampleFileName", () => {
  it("gives the same name as Rust's template for every shared fixture", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(40);
    for (const item of fixtures) {
      const { fileName, audioOnly, audioFormat } = item as Record<string, unknown>;
      expect(exampleFileName(s({ fileName, ...(audioOnly === undefined ? {} : { audioOnly, audioFormat }) })), item.name).toBe(item.example);
    }
  });

  it("names the default profile by title alone", () => {
    expect(exampleFileName(base)).toBe("Never Gonna Give You Up.mp4");
  });

  it("shows either extension for the best audio format, its slash not a folder", () => {
    expect(exampleFileName(s({ audioOnly: true, audioFormat: "best" }))).toBe("Never Gonna Give You Up.(m4a/opus)");
    expect(exampleFileName(s({ audioOnly: true, audioFormat: "best" }), "\\")).toBe("Never Gonna Give You Up.(m4a/opus)");
  });

  it("uses the recode container first, then the remux one", () => {
    expect(exampleFileName(s({ remuxVideo: "mkv" }))).toBe("Never Gonna Give You Up.mkv");
    expect(exampleFileName(s({ remuxVideo: "mkv", recodeVideo: "webm" }))).toBe("Never Gonna Give You Up.webm");
  });

  it("cuts the title to the chosen length", () => {
    const long = exampleFileName(s({ fileName: [f("title", { maxLength: 60 })] }), "/", "x".repeat(100));
    expect(long).toBe(`${"x".repeat(60)}.mp4`);
  });

  it("writes folders and slashes with the separator it is given", () => {
    const fileName = [f("playlist_title", { folder: true }), f("uploader"), { kind: "sep", sep: "slash" }, f("title")] as Section[];
    expect(exampleFileName(s({ fileName }), "\\")).toBe("Favoriler\\Rick Astley\\Never Gonna Give You Up.mp4");
  });

  it("writes a slash inside a value the way yt-dlp does", () => {
    expect(exampleFileName(s({ fileName: [f("upload_date", { dateFormat: "y-slash-m" }), f("title")] }))).toBe(
      "2009⧸10Never Gonna Give You Up.mp4"
    );
  });
});

describe("sample dates and separators", () => {
  it("formats the sample date in each of the nine formats", () => {
    expect(DATE_FORMATS.map(d => formatSampleDate(d.key))).toEqual([
      "2009-10-25",
      "20091025",
      "25/10/2009",
      "10-25-2009",
      "October 25, 2009",
      "2009",
      "2009/10",
      "25.10.2009",
      "2009-10"
    ]);
  });

  it("has the preset separator texts", () => {
    expect(Object.values(SEP_TEXT)).toEqual([" - ", "_", ".", "/", " ", " [", "] ", " (", ") "]);
  });
});

describe("normalizeSections", () => {
  it("follows Rust's repairs", () => {
    expect(normalizeSections([])).toEqual([f("title")]);
    expect(normalizeSections([f("junk"), { kind: "sep", sep: "dash" }])).toEqual([f("title")]);
    expect(normalizeSections([f("playlist_index"), { kind: "sep", sep: "slash" }, f("title")])).toEqual([f("playlist_index"), f("title")]);
    expect(normalizeSections([f("genres", { folder: true }), f("title")])).toEqual([f("genres"), f("title")]);
    // Quality is never written in audio: a slash after it, default text or not, would start the path.
    expect(normalizeSections([f("quality", { defaultText: "ses" }), { kind: "sep", sep: "slash" }, f("title")])).toEqual([
      f("quality", { defaultText: "ses" }),
      f("title")
    ]);
    expect(normalizeSections([f("title", { padding: 3, maxLength: 501, asciiOnly: true })])).toEqual([f("title")]);
    expect(normalizeSections([f("view_count", { padding: 11 }), f("title")])).toEqual([f("view_count"), f("title")]);
    const six = ["uploader", "channel", "album", "artist", "genre", "series"].map(k => f(k, { folder: true }));
    const out = normalizeSections([...six, f("title")]);
    expect(out.filter(x => x.kind === "field" && x.mods?.folder).length).toBe(5);
    expect(out[5]).toEqual(f("series"));
    expect(normalizeSections(Array.from({ length: 60 }, () => f("id")))).toHaveLength(40);
  });

  it("keeps a trailing slash for the name part added after it", () => {
    const waiting = [f("title"), { kind: "sep", sep: "slash" }] as Section[];
    expect(normalizeSections(waiting)).toEqual(waiting);
    expect(exampleFileName(s({ fileName: waiting }))).toBe("Never Gonna Give You Up.mp4");
  });
});

describe("fallback options", () => {
  it("writes a custom date format with every allowed code", () => {
    expect(strftimeSample("%a %A %b %B %d %H %I %j %m %M %p %S %U %W %y %Y")).toBe("Sun Sunday Oct October 25 00 12 298 10 00 AM 00 43 42 09 2009");
  });

  it("keeps a fallback field only of the same type, and trims the texts", () => {
    const raw: Section[] = [
      f("channel", { altField: "upload_date" }),
      f("view_count", { altField: "duration" }),
      f("album", { altField: "album" }),
      f("title", { customDate: "%Y" }),
      f("playlist_title", { defaultText: "  Tekler " }),
      f("release_date", { altField: "upload_date", customDate: " %Y " })
    ];
    expect(normalizeSections(raw)).toEqual([
      f("channel"),
      f("view_count"),
      f("album"),
      f("title"),
      f("playlist_title", { defaultText: "Tekler" }),
      f("release_date", { altField: "upload_date", customDate: "%Y" })
    ]);
  });

  it("leaves the quality out of an audio download even with a default text", () => {
    const fileName = [f("title"), { kind: "sep", sep: "dash" } as Section, f("quality", { defaultText: "ses" })];
    expect(exampleFileName(s({ fileName, audioOnly: true }))).toBe("Never Gonna Give You Up.mp3");
    expect(exampleFileName(s({ fileName }))).toBe("Never Gonna Give You Up - 1080p.mp4");
  });
});
