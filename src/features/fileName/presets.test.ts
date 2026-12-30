import { describe, expect, it } from "vitest";
import { localizedPresets, PRESETS, presetKeyOf } from "./presets";
import { translations } from "../../i18n/translations";
import { exampleFileName, normalizeSections, type NamingSettings } from "./exampleName";

const naming = (fileName: NamingSettings["fileName"], audio = false): NamingSettings => ({
  fileName, customTemplate: null, audioOnly: audio, audioFormat: "mp3", remuxVideo: "none", recodeVideo: "none"
});

describe("name presets", () => {
  it("holds the six agreed presets in order", () => {
    expect(PRESETS.map(p => p.key)).toEqual(["simple", "titleId", "byChannel", "playlist", "music", "series"]);
  });

  it("starts with today's default list (Rust default_file_name)", () => {
    expect(PRESETS[0].fileName).toEqual([{ kind: "field", field: "title" }]);
  });

  it("each preset is already in its settled shape (saving it changes nothing)", () => {
    for (const p of PRESETS) expect(normalizeSections(p.fileName), p.key).toEqual(p.fileName);
  });

  it("each preset gives the agreed example name", () => {
    const names = PRESETS.map(p => exampleFileName(naming(p.fileName, p.key === "music")));
    expect(names).toEqual([
      "Never Gonna Give You Up.mp4",
      "Never Gonna Give You Up [dQw4w9WgXcQ].mp4",
      "Rick Astley/2009-10-25 - Never Gonna Give You Up.mp4",
      "Favoriler/03 - Never Gonna Give You Up.mp4",
      "Rick Astley/Whenever You Need Somebody/01 - Never Gonna Give You Up.mp3",
      "Hits/Season 01/S01E01 - Never Gonna Give You Up.mp4"
    ]);
  });

  it("tells lists apart by their texts", () => {
    const series = PRESETS.find(p => p.key === "series")!.fileName;
    expect(presetKeyOf(series)).toBe("series");
    expect(presetKeyOf(series.map(x => (x.kind === "text" && x.text === "Season " ? { ...x, text: "Saison " } : x)))).toBeNull();
  });

  it("writes the season in the interface's language, and knows the preset in either", () => {
    const tr = localizedPresets(translations.turkish["fileName.preset.seasonText"]);
    const series = tr.find(p => p.key === "series")!.fileName;
    expect(exampleFileName(naming(series))).toBe("Hits/Sezon 01/S01E01 - Never Gonna Give You Up.mp4");
    expect(localizedPresets(translations.english["fileName.preset.seasonText"])).toEqual(PRESETS);
    expect(presetKeyOf(series)).toBe("series");
    expect(tr.filter(p => p.key !== "series")).toEqual(PRESETS.filter(p => p.key !== "series"));
  });

  it("names the preset a list equals, or none", () => {
    expect(presetKeyOf(PRESETS[3].fileName)).toBe("playlist");
    expect(presetKeyOf([{ kind: "field", field: "id" }])).toBeNull();
  });

  it("reads a preset whatever its mods' key order, empty mods or options switched off", () => {
    const music = PRESETS[4].fileName.map(s =>
      s.kind === "field" ? { ...s, mods: Object.fromEntries(Object.entries({ sanitize: false, ...(s.mods ?? {}) }).reverse()) } : s
    );
    expect(presetKeyOf(music)).toBe("music");
    expect(presetKeyOf([{ kind: "field", field: "title", mods: {} }])).toBe("simple");
    expect(presetKeyOf([{ kind: "field", field: "title", mods: { folder: true } }])).toBeNull();
  });

  it("each preset has a name in both languages", () => {
    for (const p of PRESETS) {
      expect(translations.english[`fileName.preset.${p.key}`], p.key).toBeTruthy();
      expect(translations.turkish[`fileName.preset.${p.key}`], p.key).toBeTruthy();
    }
  });
});
