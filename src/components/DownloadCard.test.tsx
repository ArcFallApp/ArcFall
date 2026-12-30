// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DownloadCard } from "./DownloadCard";
import { useMenuStore } from "../store/useMenu";
import { translations } from "../i18n/translations";
import type { DownloadItem } from "../types";
import { useSettingsStore } from "../features/settings/useSettingsStore";
import { useDependencyStore } from "../features/dependencies/useDependencyStore";
import { useDownloads } from "../store/useDownloads";
import { useStartScheduleStore } from "../features/startSchedule/useStartScheduleStore";
import { ipc } from "../lib/ipc";
import { advancedProfileDefaults, type CookieBrowser, type Profile } from "../lib/ipc/types";

const item = (over: Partial<DownloadItem> = {}): DownloadItem => ({
  id: "d1",
  url: "https://example.com/v",
  status: "completed",
  format: "mp4",
  quality: "1080p",
  title: "Clip",
  percent: 100,
  ...over
});

describe("DownloadCard", () => {
  afterEach(() => cleanup());

  it("an archive-skipped card says so instead of Completed", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadCard item={item({ skipped: "archive" })} onCancel={() => {}} />);
    expect(screen.getByText(translations.turkish["gridView.status.archived"])).toBeTruthy();
    expect(screen.queryByText(translations.turkish["gridView.status.completed"])).toBeNull();
  });

  it("a completed card with tvWarn shows the TV note", () => {
    useMenuStore.setState({ language: "turkish" });
    const note = translations.turkish["downloadCard.tvNote"];
    expect(note).toBe("TV'de açılmayabilir. Ayarlar'daki 'Videoyu yeniden kodla' ile MP4'e çevirebilirsin.");
    expect(translations.english["downloadCard.tvNote"]).toBe("May not play on a TV. 'Re-encode the video' in Settings can turn it into MP4.");
    const { container } = render(<DownloadCard item={item({ status: "completed", percent: 100, tvWarn: true })} onCancel={() => {}} />);
    expect(screen.getByText(note)).toBeTruthy();
    expect(container.querySelector("[data-card-tv-note]")?.getAttribute("title")).toBe(note);
    cleanup();
    const plain = render(<DownloadCard item={item({ status: "completed", percent: 100 })} onCancel={() => {}} />);
    expect(plain.container.querySelector("[data-card-tv-note]")).toBeNull();
    cleanup();
    const failed = render(<DownloadCard item={item({ status: "error", error: "x", tvWarn: true })} onCancel={() => {}} />);
    expect(failed.container.querySelector("[data-card-tv-note]")).toBeNull();
  });

  const parts = { items: [{ start: 0, end: 10 }, { start: 20, end: 30 }, { title: "Outro", start: 50, end: 60 }], exact: false };

  it("a part card shows a '3 parts' tag before the title", () => {
    useMenuStore.setState({ language: "english" });
    render(<DownloadCard item={item({ sections: parts })} onCancel={() => {}} />);
    expect(screen.getByText("3 parts")).toBeTruthy();
    expect([translations.turkish["gridView.tag.parts"], translations.english["gridView.tag.parts"]]).toEqual(["{n} parça", "{n} parts"]);
  });

  it("a one-part card says '1 part'", () => {
    useMenuStore.setState({ language: "english" });
    render(<DownloadCard item={item({ sections: { items: [{ start: 0, end: 10 }], exact: false } })} onCancel={() => {}} />);
    expect(screen.getByText("1 part")).toBeTruthy();
  });

  it("a running part card at 0% says Cutting…", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadCard item={item({ sections: parts, status: "downloading", percent: 0 })} onCancel={() => {}} />);
    expect(screen.getByText(translations.turkish["gridView.status.cutting"])).toBeTruthy();
    expect([translations.turkish["gridView.status.cutting"], translations.english["gridView.status.cutting"]]).toEqual(["Kesiliyor…", "Cutting…"]);
  });

  it("a running part card with a percent shows the percent", () => {
    useMenuStore.setState({ language: "english" });
    render(<DownloadCard item={item({ sections: parts, status: "downloading", percent: 40 })} onCancel={() => {}} />);
    expect(screen.getByText("40%")).toBeTruthy();
    expect(screen.queryByText("Cutting…")).toBeNull();
  });

  it("a trial card is tagged and says no file was made", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadCard item={item({ skipped: "dryRun", dryRun: true })} onCancel={() => {}} />);
    expect(screen.getByText(translations.turkish["gridView.status.dryRun"])).toBeTruthy();
    expect(screen.getByText(translations.turkish["gridView.tag.trial"])).toBeTruthy();
    expect(translations.english["gridView.status.dryRun"]).toBe("Trial finished — no file created");
    expect(translations.turkish["gridView.status.dryRun"]).toBe("Deneme bitti — dosya oluşmadı");
    expect([translations.turkish["gdma.dryRun"], translations.english["gdma.dryRun"]]).toEqual(["İndirmeden dene", "Try without downloading"]);
    expect([translations.turkish["gridView.tag.trial"], translations.english["gridView.tag.trial"]]).toEqual(["Deneme", "Trial"]);
    expect(translations.turkish["notification.messages.trialFinished"]).toBeTruthy();
    expect(translations.english["notification.messages.trialFinished"]).toBeTruthy();
  });

  it("a failed card says why under Failed, the whole text on hover", () => {
    useMenuStore.setState({ language: "english" });
    const why = "This video needs you to be logged in.";
    render(<DownloadCard item={item({ status: "error", error: why })} onCancel={() => {}} />);
    expect(screen.getByText(translations.english["gridView.status.failed"])).toBeTruthy();
    expect(screen.getByText(why).getAttribute("title")).toBe(why);
  });

  it("an error no rule could translate shows a plain reason, yt-dlp's line on hover", () => {
    useMenuStore.setState({ language: "turkish" });
    const raw = "ERROR: [generic] x: Something odd happened";
    render(<DownloadCard item={item({ status: "error", error: raw, rawError: raw })} onCancel={() => {}} />);
    expect(screen.queryByText(raw)).toBeNull();
    const line = screen.getByText(translations.turkish["notification.messages.downloadFailed"]);
    expect(line.getAttribute("title")).toBe(raw);
  });

  it("a finished card shows no time left: yt-dlp's last value (NA, 0:00) means nothing once done", () => {
    useMenuStore.setState({ language: "english" });
    for (const status of ["completed", "error", "cancelled"] as const) {
      render(<DownloadCard item={item({ status, eta: "NA", elapsed: "0:19", speed: "3.1 MB/s" })} onCancel={() => {}} />);
      expect(screen.queryByText("NA")).toBeNull();
      expect(screen.queryByText("0:19")).toBeNull();
      expect(screen.getByText("3.1 MB/s")).toBeTruthy();
      cleanup();
    }
  });

  it("a running card still shows the time left", () => {
    useMenuStore.setState({ language: "english" });
    render(<DownloadCard item={item({ status: "downloading", percent: 40, eta: "0:12" })} onCancel={() => {}} />);
    expect(screen.getByText("0:12")).toBeTruthy();
  });

  it("a failed card without a reason shows only Failed", () => {
    useMenuStore.setState({ language: "english" });
    const { container } = render(<DownloadCard item={item({ status: "error" })} onCancel={() => {}} />);
    expect(container.querySelector("[data-card-error]")).toBeNull();
  });
});

describe("Retry with cookies on a failed card", () => {
  afterEach(() => cleanup());
  const en = translations.english;
  const withProfile = (browser: CookieBrowser | null) => {
    const profiles: Profile[] =
      browser === null
        ? []
        : [
            {
              id: "music",
              name: "Müzik",
              settings: {
                outputDir: null,
                fileName: [{ kind: "field", field: "title" }],
                audioOnly: false,
                quality: "1080p",
                audioFormat: "mp3",
                writeSubs: false,
                subLangs: "en",
                embedSubs: false,
                embedThumbnail: false,
                embedMetadata: true,
                ...advancedProfileDefaults,
                cookiesBrowser: browser
              }
            }
          ];
    useSettingsStore.setState({ view: { profiles } as any });
  };
  const failed = (over: Partial<DownloadItem> = {}) =>
    item({ status: "error", profileId: "music", cookieRetry: true, error: "login", ...over });

  it("shows for a login error of a run without cookies and calls the retry", () => {
    useMenuStore.setState({ language: "english" });
    withProfile("firefox");
    const onRetry = vi.fn();
    render(<DownloadCard item={failed()} onCancel={() => {}} onRetryWithCookies={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: en["downloadCard.retryWithCookies"] }));
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: "d1" }));
    expect(onRetry.mock.calls[0]).toHaveLength(1);
  });

  it("is hidden when the error offers no retry or the card's profile is gone", () => {
    useMenuStore.setState({ language: "english" });
    withProfile("firefox");
    const { rerender } = render(<DownloadCard item={failed({ cookieRetry: false })} onCancel={() => {}} onRetryWithCookies={vi.fn()} />);
    expect(screen.queryByRole("button", { name: en["downloadCard.retryWithCookies"] })).toBeNull();
    withProfile(null);
    rerender(<DownloadCard item={failed()} onCancel={() => {}} onRetryWithCookies={vi.fn()} />);
    expect(screen.queryByRole("button", { name: en["downloadCard.retryWithCookies"] })).toBeNull();
  });

  it("without a browser it asks which one first, then retries with it", () => {
    useMenuStore.setState({ language: "english" });
    withProfile("none");
    const onRetry = vi.fn();
    render(<DownloadCard item={failed()} onCancel={() => {}} onRetryWithCookies={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: en["downloadCard.retryWithCookies"] }));
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Firefox/ }));
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: "d1" }), "firefox");
  });
});

describe("Pick a format on a failed card", () => {
  afterEach(() => cleanup());

  it("format_pick_link_on_format_error", () => {
    useMenuStore.setState({ language: "turkish" });
    const onPickFormat = vi.fn();
    const failed = item({ status: "error", error: "x", formatPick: true, profileId: "music" });
    render(<DownloadCard item={failed} onCancel={() => {}} onPickFormat={onPickFormat} />);
    fireEvent.click(screen.getByRole("button", { name: translations.turkish["downloadCard.pickFormat"] }));
    expect(onPickFormat).toHaveBeenCalledWith(failed);
  });

  it("no link for other errors", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadCard item={item({ status: "error", error: "x" })} onCancel={() => {}} onPickFormat={vi.fn()} />);
    expect(screen.queryByRole("button", { name: translations.turkish["downloadCard.pickFormat"] })).toBeNull();
  });
});

describe("Update and retry on a failed card", () => {
  const tr = translations.turkish;
  beforeEach(() => {
    useMenuStore.setState({ language: "turkish" });
    useDependencyStore.setState({ installing: false });
    useDownloads.setState({ items: [] });
  });
  afterEach(() => cleanup());

  it("a site change offers the button, which runs the update", () => {
    const onUpdate = vi.fn();
    const failed = item({ status: "error", error: "x", ytdlpUpdate: true });
    render(<DownloadCard item={failed} onCancel={() => {}} onUpdateAndRetry={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: tr["downloadCard.updateAndRetry"] }));
    expect(onUpdate).toHaveBeenCalledWith(failed);
  });

  it("while another download runs it waits and says why", () => {
    useDownloads.setState({ items: [item({ id: "other", status: "downloading" })] });
    render(<DownloadCard item={item({ status: "error", error: "x", ytdlpUpdate: true })} onCancel={() => {}} onUpdateAndRetry={vi.fn()} />);
    const button = screen.getByRole("button", { name: tr["downloadCard.updateWaits"] }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("during an install it says it is updating", () => {
    useDependencyStore.setState({ installing: true });
    render(<DownloadCard item={item({ status: "error", error: "x", ytdlpUpdate: true })} onCancel={() => {}} onUpdateAndRetry={vi.fn()} />);
    expect((screen.getByRole("button", { name: tr["downloadCard.updating"] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("no button for other errors", () => {
    render(<DownloadCard item={item({ status: "error", error: "x" })} onCancel={() => {}} onUpdateAndRetry={vi.fn()} />);
    expect(screen.queryByRole("button", { name: tr["downloadCard.updateAndRetry"] })).toBeNull();
  });
});

describe("finish sparkle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 1, 12));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    // jsdom lays nothing out: put the card on screen, or its sparks (rightly) stay off.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 300, 300, 6));
    useMenuStore.setState({ language: "english" });
    useSettingsStore.setState({ view: { app: { decorations: true, reduceMotion: false }, profiles: [] } as any });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useSettingsStore.setState({ view: null });
  });
  const sparks = () => document.body.querySelector("[data-done-sparks]");
  const day = { motion: true, sparkTone: "firuze", doneSpark: true } as const;

  it("a card that finishes in front of you glints, lights its edge and sparks", () => {
    const { container, rerender } = render(
      <DownloadCard item={item({ status: "downloading", percent: 97 })} onCancel={() => {}} decor={day} />
    );
    rerender(<DownloadCard item={item()} onCancel={() => {}} decor={day} />);
    act(() => void vi.advanceTimersByTime(250)); // the card's state settles
    expect(container.querySelector("[data-bar-glint]")).not.toBeNull();
    expect(container.querySelector("[data-card-glow]")).not.toBeNull();
    act(() => void vi.advanceTimersByTime(760));
    expect(sparks()).not.toBeNull();
    // The card stays usable meanwhile.
    fireEvent.click(screen.getByLabelText(translations.english["gridView.more"]));
    expect(screen.getAllByRole("button").length).toBeGreaterThan(1);
  });

  it("a card shown without the day (the list, decorations off) does nothing", () => {
    const { container, rerender } = render(
      <DownloadCard item={item({ status: "downloading", percent: 97 })} onCancel={() => {}} />
    );
    rerender(<DownloadCard item={item()} onCancel={() => {}} />);
    expect(container.querySelector("[data-card-glow]")).toBeNull();
  });

  it("a card already finished when shown does nothing", () => {
    const { container } = render(<DownloadCard item={item()} onCancel={() => {}} decor={day} />);
    expect(container.querySelector("[data-bar-glint]")).toBeNull();
    expect(container.querySelector("[data-card-glow]")).toBeNull();
    act(() => void vi.advanceTimersByTime(760));
    expect(sparks()).toBeNull();
  });

  it("a card removed mid-sparkle leaves nothing on the body", () => {
    const { rerender, unmount } = render(
      <DownloadCard item={item({ status: "downloading", percent: 97 })} onCancel={() => {}} decor={day} />
    );
    rerender(<DownloadCard item={item()} onCancel={() => {}} decor={day} />);
    act(() => void vi.advanceTimersByTime(250)); // the card's state settles
    act(() => void vi.advanceTimersByTime(800));
    expect(sparks()).not.toBeNull();
    unmount();
    expect(sparks()).toBeNull();
  });
});

describe("DownloadCard: the start schedule", () => {
  const TODAY_AT = (h: number) => new Date(2026, 11, 28, h, 0).getTime();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: TODAY_AT(18) });
    useMenuStore.setState({ language: "turkish" });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useStartScheduleStore.setState({ gate: { open: true, opensAtMs: null, startNow: [], schedulePaused: [] } });
  });
  const closed = (over: Partial<{ startNow: string[]; schedulePaused: string[] }> = {}) =>
    useStartScheduleStore.setState({
      gate: { open: false, opensAtMs: TODAY_AT(23), startNow: [], schedulePaused: [], ...over }
    });

  it("a queued card behind a closed gate waits, and 'Şimdi indir' asks Rust to start it", () => {
    closed();
    const startNow = vi.spyOn(ipc, "downloadStartNow").mockResolvedValue(true as never);
    render(<DownloadCard item={item({ status: "queued", percent: 0 })} onCancel={() => {}} />);
    expect(screen.getByText("Bekliyor · 23:00'te başlar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Şimdi indir" }));
    expect(startNow).toHaveBeenCalledWith({ id: "d1" });
    startNow.mockRestore();
  });

  it("an open gate shows no 'Şimdi indir'", () => {
    render(<DownloadCard item={item({ status: "queued", percent: 0 })} onCancel={() => {}} />);
    expect(screen.queryByRole("button", { name: "Şimdi indir" })).toBeNull();
  });

  it("a card the schedule paused says when it resumes", () => {
    closed({ schedulePaused: ["d1"] });
    render(<DownloadCard item={item({ status: "paused", paused: true, percent: 40 })} onCancel={() => {}} />);
    expect(screen.getByText("Duraklatıldı · 23:00'te devam")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Şimdi indir" })).toBeTruthy();
  });

  it("a card the user paused is not the schedule's", () => {
    closed();
    render(<DownloadCard item={item({ status: "paused", paused: true, percent: 40 })} onCancel={() => {}} />);
    expect(screen.queryByRole("button", { name: "Şimdi indir" })).toBeNull();
  });
});
