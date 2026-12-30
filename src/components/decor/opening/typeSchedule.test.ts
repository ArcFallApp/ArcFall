import { describe, expect, it } from "vitest";
import { SOZ_LINES, typeSchedule } from "./typeSchedule";

const half = () => 0.5;
// 0.9 × (85 + 70·0.5) for a letter, 0.9 × (150 + 60·0.5) for a space
const LETTER = 108;
const SPACE = 162;

describe("typeSchedule", () => {
  it("types every character of both lines, the first at 1700 ms", () => {
    const s = typeSchedule(SOZ_LINES, half);
    expect(s.chars.length).toBe(38);
    expect(s.chars.map(c => c.ch).join("")).toBe(SOZ_LINES.join(""));
    expect(s.chars[0].at).toBe(1700);
    expect(s.chars[0]).toMatchObject({ line: 0, index: 0 });
  });

  it("waits a letter's or a space's delay after each key", () => {
    const { chars } = typeSchedule(SOZ_LINES, half);
    expect(chars[1].at - chars[0].at).toBeCloseTo(LETTER);
    // "Egemenlik" is 9 letters; the 10th char (index 9) is the space
    expect(chars[10].at - chars[9].at).toBeCloseTo(SPACE);
  });

  it("pauses 380 + 260 ms at the line break, moving the cursor between them", () => {
    const s = typeSchedule(SOZ_LINES, half);
    const last0 = s.chars[25];
    const first1 = s.chars[26];
    expect(first1).toMatchObject({ line: 1, index: 0, ch: "m" });
    expect(first1.at - last0.at).toBeCloseTo(LETTER + 380 + 260);
    expect(s.cursorMoves).toEqual([{ line: 1, at: expect.closeTo(last0.at + LETTER + 380, 5) }]);
  });

  it("ends 120 ms after the last key's delay", () => {
    const s = typeSchedule(SOZ_LINES, half);
    expect(s.endAt).toBeCloseTo(s.chars[37].at + LETTER + 120);
  });

  it("gives each key its own small push, tilt and ink", () => {
    expect(typeSchedule(["a"], () => 0).chars[0]).toMatchObject({ dy: -0.8, rot: -0.9, op: 0.8 });
    expect(typeSchedule(["a"], () => 1).chars[0]).toMatchObject({ dy: 0.8, rot: 0.9, op: 1 });
  });
});
