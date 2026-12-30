// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({
  ipc: {
    appUpdateCheck: vi.fn(),
    appUpdateInstall: vi.fn(() => new Promise(() => {})),
    appUpdateCancel: vi.fn(() => Promise.resolve(true)),
    onAppUpdateProgress: vi.fn(() => () => {}),
    setStoredPreferences: vi.fn(() => Promise.resolve())
  }
}));

const { useMenuStore } = await import("../../store/useMenu");
const { useAppUpdateStore } = await import("../../features/appUpdate/useAppUpdateStore");
const { AppUpdateModal } = await import("./AppUpdateModal");

const initial = useAppUpdateStore.getState();
const info = { version: "1.0.1", current: "1.0.0", size: 22_440_000, notes: null };
const side = (n: number) => ({
  title: "Başlık",
  intro: "Giriş",
  highlights: Array.from({ length: n }, (_, i) => ({ icon: "star" as const, title: `Öne çıkan ${i}`, text: "metin" })),
  fixes: []
});
const notes = { version: "1.0.1", date: "2026-12-30", tr: side(5), en: side(5) };

beforeEach(() => {
  useMenuStore.setState({ language: "turkish" });
  useAppUpdateStore.setState(initial, true);
});
afterEach(cleanup);

describe("AppUpdateModal", () => {
  it("ready_shows_title_current_and_size", () => {
    useAppUpdateStore.setState({ phase: "ready", info, notes });
    render(<AppUpdateModal />);
    expect(screen.getByText("ArcFall 1.0.1 hazır")).toBeTruthy();
    expect(screen.getByText(/Sen 1\.0\.0 kullanıyorsun/)).toBeTruthy();
    expect(screen.getByText("21,4 MB")).toBeTruthy();
    expect(screen.queryByText(/imzal/i)).toBeNull();
    expect(screen.getByText("Güncelle ve yeniden başlat")).toBeTruthy();
    expect(screen.getByText(/Tüm sürüm notları/).closest("a")?.getAttribute("href")).toBe(
      "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1"
    );
  });

  it("ready_shows_at_most_three_highlights", () => {
    useAppUpdateStore.setState({ phase: "ready", info, notes });
    render(<AppUpdateModal />);
    expect(screen.getAllByText(/^Öne çıkan \d$/)).toHaveLength(3);
  });

  it("no_notes_still_shows_buttons", () => {
    useAppUpdateStore.setState({ phase: "ready", info, notes: null });
    render(<AppUpdateModal />);
    expect(screen.queryByText(/Öne çıkan/)).toBeNull();
    expect(screen.queryByText(/Yeni sürüm ·/i)).toBeNull();
    expect(screen.getByText("Sonra")).toBeTruthy();
    expect(screen.getByText("Güncelle ve yeniden başlat")).toBeTruthy();
  });

  it("escape_is_later", () => {
    useAppUpdateStore.setState({ phase: "ready", info, notes });
    render(<AppUpdateModal />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppUpdateStore.getState().phase).toBe("idle");
  });

  it("installing_shows_steps_and_waiting_note", () => {
    useAppUpdateStore.setState({ phase: "installing", info, notes, progress: { stage: "waiting", running: 2 } });
    render(<AppUpdateModal />);
    expect(screen.getByText("ArcFall 1.0.1 indiriliyor")).toBeTruthy();
    expect(screen.getByText("İndiriliyor")).toBeTruthy();
    expect(screen.getByText("Doğrulanıyor")).toBeTruthy();
    expect(screen.getByText("Yeniden başlatılıyor")).toBeTruthy();
    expect(screen.getByText(/2 indirme sürüyor/)).toBeTruthy();
    // Escape does nothing while installing; only Cancel stops it.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppUpdateStore.getState().phase).toBe("installing");
    expect(screen.queryByLabelText("Kapat")).toBeNull();
    expect(screen.getByText("İptal")).toBeTruthy();
  });

  it("installing_shows_downloaded_size", () => {
    useAppUpdateStore.setState({
      phase: "installing",
      info,
      notes,
      progress: { stage: "downloading", received: 8_493_465, total: 22_440_000 }
    });
    render(<AppUpdateModal />);
    expect(screen.getByText(/8,1 MB \/ 21,4 MB/)).toBeTruthy();
  });

  it("failed_shows_try_again", () => {
    const install = vi.fn(async () => {});
    useAppUpdateStore.setState({ phase: "failed", info, notes, error: "badChecksum", install });
    render(<AppUpdateModal />);
    expect(screen.getByText("ArcFall 1.0.1 hazır")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/bozuk/i);
    fireEvent.click(screen.getByText("Tekrar dene"));
    expect(install).toHaveBeenCalled();
  });

  it("is hidden when idle", () => {
    render(<AppUpdateModal />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
