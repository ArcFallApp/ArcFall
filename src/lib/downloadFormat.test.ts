// Which card icon / play label a download's format gets.
import { describe, expect, it } from "vitest";
import { isAudioFormat } from "./downloadFormat";

describe("isAudioFormat", () => {
  it("knows the profile's audio formats and common audio-only containers", () => {
    for (const f of ["mp3", "m4a", "opus", "flac", "wav", "best", "aac", "ogg", "weba", "MP3"]) {
      expect(isAudioFormat(f)).toBe(true);
    }
  });

  it("treats video containers (a chosen format, recode/remux targets) as video", () => {
    for (const f of ["mp4", "webm", "mkv", "mov", "avi", "flv", ""]) {
      expect(isAudioFormat(f)).toBe(false);
    }
  });
});
