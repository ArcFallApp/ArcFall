// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
// A restored card reads its log from Rust; here only the call is checked.
const seedLogs = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/useSeedLogs", () => ({ useSeedLogs: seedLogs }));
import { TerminalView } from "./TerminalView";
import { useMenuStore } from "../../store/useMenu";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { translations } from "../../i18n/translations";
import type { DownloadItem } from "../../types";

const tr = translations.turkish;
const failed = (over: Partial<DownloadItem> = {}): DownloadItem => ({
  id: "d1",
  url: "https://example.com/v",
  status: "error",
  format: "mp4",
  quality: "1080p",
  title: "Clip",
  percent: 40,
  error: "Bu video giriş istiyor.",
  rawError: "ERROR: Sign in",
  ...over
});
const view = (items: DownloadItem[], extra: Partial<React.ComponentProps<typeof TerminalView>> = {}) =>
  render(
    <TerminalView items={items} selectedId="d1" onSelect={() => {}} format="mp4" quality="best" outputDir="C:\\dl" logs={{}} {...extra} />
  );

describe("TerminalView: a failed download", () => {
  afterEach(() => cleanup());

  it("its thumbnail in the side list carries the red '!' naming the reason", () => {
    useMenuStore.setState({ language: "turkish" });
    view([failed()]);
    expect(screen.getByRole("img", { name: "Bu video giriş istiyor." })).toBeTruthy();
  });

  it("a cancelled one is not marked", () => {
    useMenuStore.setState({ language: "turkish" });
    view([failed({ status: "cancelled", error: undefined, rawError: undefined })]);
    expect(screen.queryByRole("img", { name: tr["notification.messages.downloadFailed"] })).toBeNull();
  });

  it("the menu offers the fix its error asks for", () => {
    useMenuStore.setState({ language: "turkish" });
    useSettingsStore.setState({ view: { profiles: [] } as any });
    const picked: DownloadItem[] = [];
    view([failed({ formatPick: true })], { onPickFormat: it => picked.push(it) });
    fireEvent.click(document.querySelector("svg.lucide-menu")!.closest("button")!);
    fireEvent.click(screen.getByText(tr["downloadCard.pickFormat"]));
    expect(picked.map(p => p.id)).toEqual(["d1"]);
  });

  it("hovering the row names the reason and where to try again", async () => {
    useMenuStore.setState({ language: "turkish" });
    view([failed()]);
    fireEvent.mouseEnter(screen.getByText("Clip", { selector: "aside div" }).closest("button")!);
    expect(await screen.findByText(tr["terminal.errorHint"])).toBeTruthy();
  });
});

describe("TerminalView: a restored card's log", () => {
  afterEach(() => {
    cleanup();
    seedLogs.mockClear();
  });

  it("the selected card with no log on this page asks Rust for it", () => {
    view([failed()]);
    expect(seedLogs).toHaveBeenLastCalledWith("d1", false);
  });

  it("a card that has its log does not need it", () => {
    view([failed()], { logs: { d1: ["x"] } });
    expect(seedLogs).toHaveBeenLastCalledWith("d1", true);
  });
});
