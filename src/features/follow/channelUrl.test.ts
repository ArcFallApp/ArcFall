import { describe, expect, it } from "vitest";
import { channelUrl } from "./channelUrl";

describe("channelUrl", () => {
  it("accepts YouTube channel links, with or without a tab", () => {
    for (const url of [
      "https://www.youtube.com/@someone",
      "https://youtube.com/@someone/videos",
      "https://m.youtube.com/@some.one/shorts/",
      "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv",
      "https://www.youtube.com/channel/UCabc_-1/streams",
      "https://www.youtube.com/c/Name/featured",
      "https://www.youtube.com/user/name?si=x",
      "  https://www.youtube.com/@someone  "
    ]) {
      expect(channelUrl(url), url).toBe(true);
    }
  });

  it("refuses videos, playlists, a single Short and other sites", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=abc",
      "https://youtu.be/abc",
      "https://www.youtube.com/playlist?list=PL1",
      "https://www.youtube.com/shorts/abc",
      "https://www.youtube.com/@someone/community",
      "https://www.youtube.com/@someone/videos/extra",
      "https://notyoutube.com/@someone",
      "https://vimeo.com/someone",
      "youtube.com/@someone",
      ""
    ]) {
      expect(channelUrl(url), url).toBe(false);
    }
  });
});
