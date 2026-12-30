import { describe, expect, it } from "vitest";
import { FIELDS, GROUPS, fieldByKey } from "./fields";

describe("field table", () => {
  it("holds the 97 fields Rust reads, in seven groups", () => {
    expect(FIELDS).toHaveLength(97);
    expect(GROUPS).toEqual(["common", "general", "playlist", "chapter", "episode", "track", "section"]);
    expect(new Set(FIELDS.map(f => f.group))).toEqual(new Set(GROUPS));
  });

  it("finds a field by key", () => {
    expect(fieldByKey("uploader")?.expr).toBe("uploader,channel");
    expect(fieldByKey("quality")?.type).toBe("quality");
    expect(fieldByKey("ext")).toBeUndefined();
  });
});
