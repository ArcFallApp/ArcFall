import { describe, expect, it } from "vitest";
import { filterProfiles } from "./filterProfiles";

const opts = [
  { id: "default", name: "Default" },
  { id: "a", name: "Video Test" },
  { id: "b", name: "Test Audio" },
  { id: "c", name: "Music" }
];
const names = (needle: string) => filterProfiles(opts, needle).map(p => p.name);

describe("filterProfiles", () => {
  it("lists every profile when the filter is empty or blank", () => {
    expect(names("")).toEqual(["Default", "Video Test", "Test Audio", "Music"]);
    expect(names("  ")).toEqual(["Default", "Video Test", "Test Audio", "Music"]);
  });

  it("finds a word anywhere in the name, ignoring case", () => {
    expect(names("TEST")).toEqual(["Test Audio", "Video Test"]);
    expect(names("usi")).toEqual(["Music"]);
  });

  it("puts names that start with the text before the others", () => {
    expect(names("te")).toEqual(["Test Audio", "Video Test"]);
  });

  it("keeps Default on top when it matches", () => {
    expect(names("t")).toEqual(["Default", "Test Audio", "Video Test"]);
    expect(names("a")).toEqual(["Default", "Test Audio"]);
  });

  it("finds nothing when no name holds the text", () => {
    expect(names("zzz")).toEqual([]);
  });
});
