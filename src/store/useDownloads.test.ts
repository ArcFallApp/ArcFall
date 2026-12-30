// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARDS_KEY } from "../lib/sessionStore";
import type { SectionsChoice } from "../lib/ipc/types";
import { useDownloads } from "./useDownloads";

describe("upsertItem", () => {
  beforeEach(() => {
    sessionStorage.clear();
    useDownloads.setState({ items: [], logs: {} });
  });

  it("a new card keeps the profile its first try used", () => {
    useDownloads.getState().upsertItem({ id: "a", url: "https://soundcloud.com/x/y", status: "metadata", profileId: "music" });
    expect(useDownloads.getState().items[0].profileId).toBe("music");
  });

  it("a later update without a profile does not drop it", () => {
    const { upsertItem } = useDownloads.getState();
    upsertItem({ id: "a", url: "https://soundcloud.com/x/y", status: "metadata", profileId: "music" });
    upsertItem({ id: "a", status: "error", error: "boom" });
    expect(useDownloads.getState().items[0]).toMatchObject({ profileId: "music", status: "error", error: "boom" });
  });

  it("a new card keeps the browser its first try sent cookies from", () => {
    // The error message names this browser ("Edge is open, ...") and hides "Retry with cookies".
    useDownloads.getState().upsertItem({
      id: "a",
      url: "https://youtube.com/watch?v=x",
      status: "metadata",
      cookiesBrowser: "edge",
      cookieRetry: false
    });
    expect(useDownloads.getState().items[0]).toMatchObject({ cookiesBrowser: "edge", cookieRetry: false });
  });

  it("a new card keeps its parts, format choice and trial mark", () => {
    // The card tag ("2 parts"), Restart and the trial look read these from the first upsert.
    const sections: SectionsChoice = { items: [{ title: "Intro", start: 0, end: 10 }], exact: false };
    const formatChoice = { formatId: "18", container: "mp4", label: "360p" } as any;
    useDownloads.getState().upsertItem({
      id: "a",
      url: "https://youtube.com/watch?v=x",
      status: "metadata",
      sections,
      formatChoice,
      dryRun: true
    });
    expect(useDownloads.getState().items[0]).toMatchObject({ sections, formatChoice, dryRun: true });
  });

  it("a new card keeps a given thumbnail when the link has no YouTube id", () => {
    useDownloads.getState().upsertItem({ id: "t", url: "https://example.com/v", thumb: "https://example.com/t.jpg" });
    expect(useDownloads.getState().items[0].thumb).toBe("https://example.com/t.jpg");
  });
});

describe("cards in sessionStorage", () => {
  beforeEach(() => {
    sessionStorage.clear();
    useDownloads.setState({ items: [], logs: {} });
  });
  afterEach(() => vi.restoreAllMocks());

  it("a card is saved without logs or notifications", () => {
    useDownloads.getState().upsertItem({ id: "c1", url: "u", status: "downloading" });
    const saved = JSON.parse(sessionStorage.getItem(CARDS_KEY)!).state;
    expect(saved.items[0].id).toBe("c1");
    expect(saved).not.toHaveProperty("logs");
    expect(saved).not.toHaveProperty("notifications");
    expect(saved).not.toHaveProperty("notificationQueue");
  });

  it("cards come back in the same order after a reload", async () => {
    const { upsertItem } = useDownloads.getState();
    upsertItem({ id: "a", url: "u1", status: "downloading" });
    upsertItem({ id: "b", url: "u2", status: "completed" });
    const saved = sessionStorage.getItem(CARDS_KEY)!;
    useDownloads.setState({ items: [] });
    // The empty list was saved too; a reload finds what was there before.
    sessionStorage.setItem(CARDS_KEY, saved);
    await useDownloads.persist.rehydrate();
    expect(useDownloads.getState().items.map(i => i.id)).toEqual(["a", "b"]);
  });

  it("a storage that throws never blocks an update", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    useDownloads.getState().upsertItem({ id: "q", url: "u", status: "downloading" });
    expect(useDownloads.getState().items.map(i => i.id)).toEqual(["q"]);
  });

  it("corrupt stored data starts empty", async () => {
    sessionStorage.setItem(CARDS_KEY, "{oops");
    await useDownloads.persist.rehydrate();
    expect(useDownloads.getState().items).toEqual([]);
  });
});

describe("saving cards only when they change", () => {
  beforeEach(() => {
    sessionStorage.clear();
    useDownloads.setState({ items: [], logs: {} });
  });
  afterEach(() => vi.restoreAllMocks());

  it("a log line does not write the cards again", () => {
    useDownloads.getState().upsertItem({ id: "c1", url: "u", status: "downloading" });
    const write = vi.spyOn(Storage.prototype, "setItem");
    useDownloads.getState().appendLog("c1", "[download] 5%");
    useDownloads.getState().pushNotification({ message: "hi", type: "success" });
    expect(write).not.toHaveBeenCalled();
  });

  it("a card change still writes them", () => {
    useDownloads.getState().upsertItem({ id: "c1", url: "u", status: "downloading" });
    const write = vi.spyOn(Storage.prototype, "setItem");
    useDownloads.getState().upsertItem({ id: "c1", percent: 40 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem(CARDS_KEY)!).state.items[0].percent).toBe(40);
  });
});

describe("seedLogs", () => {
  beforeEach(() => useDownloads.setState({ items: [], logs: {} }));

  it("fills a card's empty log, keeping the last 400 lines", () => {
    const lines = Array.from({ length: 450 }, (_, i) => `line ${i}`);
    useDownloads.getState().seedLogs("c1", lines);
    const got = useDownloads.getState().logs.c1;
    expect(got).toHaveLength(400);
    expect(got[0]).toBe("line 50");
  });

  it("never replaces lines the card already has (they are newer)", () => {
    useDownloads.getState().appendLog("c1", "live");
    useDownloads.getState().seedLogs("c1", ["old"]);
    expect(useDownloads.getState().logs.c1).toEqual(["live"]);
  });
});
