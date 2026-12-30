// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DownloadList } from "./DownloadList";
import { useStartScheduleStore } from "../features/startSchedule/useStartScheduleStore";
import { ipc } from "../lib/ipc";
import { useMenuStore } from "../store/useMenu";
import { useSettingsStore } from "../features/settings/useSettingsStore";
import { translations } from "../i18n/translations";
import type { DownloadItem } from "../types";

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

describe("DownloadList", () => {
  afterEach(() => cleanup());

  it("a row still fetching its info shows the ArcFall loader in the thumbnail, as the grid card does", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[item({ status: "metadata", percent: 0, title: "~" })]} onCancel={() => {}} />);
    expect(screen.getByRole("img", { name: translations.turkish["gridView.status.fetchingInfo"] })).toBeTruthy();
  });

  it("a finished row without a thumbnail keeps the play icon, not the loader", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[item()]} onCancel={() => {}} />);
    expect(screen.queryByRole("img", { name: translations.turkish["gridView.status.fetchingInfo"] })).toBeNull();
  });

  it("a finished row shows no time left, but keeps the elapsed time", () => {
    useMenuStore.setState({ language: "english" });
    render(<DownloadList items={[item({ eta: "NA", elapsed: "0:19" })]} onCancel={() => {}} />);
    expect(screen.queryByText("NA")).toBeNull();
    expect(screen.getByText("0:19")).toBeTruthy();
  });
});

describe("DownloadList: a failed row", () => {
  afterEach(() => cleanup());
  const tr = translations.turkish;
  const failed = (over: Partial<DownloadItem> = {}) =>
    item({ status: "error", percent: 40, error: "Bu video giriş istiyor.", rawError: "ERROR: Sign in", ...over });

  it("a failed row marks its thumbnail with a red '!' that names the reason", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[failed()]} onCancel={() => {}} />);
    expect(screen.getByRole("img", { name: "Bu video giriş istiyor." })).toBeTruthy();
  });

  it("an untranslated yt-dlp line is named plainly, as on the grid card", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[failed({ error: "ERROR: Sign in" })]} onCancel={() => {}} />);
    expect(screen.getByRole("img", { name: tr["notification.messages.downloadFailed"] })).toBeTruthy();
  });

  it("a cancelled row is not marked as failed", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[item({ status: "cancelled", percent: 40 })]} onCancel={() => {}} />);
    expect(screen.queryByRole("img", { name: tr["notification.messages.downloadFailed"] })).toBeNull();
  });

  it("the bar says only 'Failed': the reason is on the thumbnail", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[failed()]} onCancel={() => {}} />);
    expect(screen.getByText(tr["gridView.status.failed"])).toBeTruthy();
    expect(screen.queryByText("Bu video giriş istiyor.")).toBeNull();
  });

  it("its menu offers the fix and runs it with the profile's browser", () => {
    useMenuStore.setState({ language: "turkish" });
    useSettingsStore.setState({ view: { profiles: [{ id: "p1", settings: { cookiesBrowser: "firefox" } }] } as any });
    const calls: unknown[][] = [];
    render(
      <DownloadList
        items={[failed({ profileId: "p1", cookieRetry: true })]}
        onCancel={() => {}}
        onRetryWithCookies={(...a) => calls.push(a)}
      />
    );
    fireEvent.click(screen.getByLabelText("More"));
    fireEvent.click(screen.getByText(tr["downloadCard.retryWithCookies"]));
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBeUndefined();
  });

  it("with no browser chosen yet, the fix asks which one first", () => {
    useMenuStore.setState({ language: "turkish" });
    useSettingsStore.setState({ view: { profiles: [{ id: "p1", settings: { cookiesBrowser: "none" } }] } as any });
    const calls: unknown[][] = [];
    render(
      <DownloadList
        items={[failed({ profileId: "p1", cookieRetry: true })]}
        onCancel={() => {}}
        onRetryWithCookies={(...a) => calls.push(a)}
      />
    );
    fireEvent.click(screen.getByLabelText("More"));
    fireEvent.click(screen.getByText(tr["downloadCard.retryWithCookies"]));
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByText(tr["settings.option.browser.firefox"]));
    expect(calls).toEqual([[expect.objectContaining({ id: "d1" }), "firefox"]]);
  });

  it("hovering the red '!' names the reason and where to try again, just below the thumbnail", async () => {
    useMenuStore.setState({ language: "turkish" });
    render(<DownloadList items={[failed()]} onCancel={() => {}} />);
    fireEvent.mouseEnter(screen.getByRole("img", { name: "Bu video giriş istiyor." }));
    expect(await screen.findByText(tr["listView.errorHint"])).toBeTruthy();
  });
});

describe("DownloadList: the start schedule", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useStartScheduleStore.setState({ gate: { open: true, opensAtMs: null, startNow: [], schedulePaused: [] } });
  });

  it("a waiting row says when it starts and offers 'Şimdi indir'", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 18, 0).getTime() });
    useMenuStore.setState({ language: "turkish" });
    useStartScheduleStore.setState({
      gate: { open: false, opensAtMs: new Date(2026, 11, 28, 23, 0).getTime(), startNow: [], schedulePaused: [] }
    });
    const startNow = vi.spyOn(ipc, "downloadStartNow").mockResolvedValue(true as never);
    render(<DownloadList items={[item({ status: "queued", percent: 0 })]} onCancel={() => {}} />);
    expect(screen.getAllByText("Bekliyor · 23:00'te başlar").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Şimdi indir" }));
    expect(startNow).toHaveBeenCalledWith({ id: "d1" });
    startNow.mockRestore();
  });
});
