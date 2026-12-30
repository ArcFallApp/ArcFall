// Screen behaviour, with the Tauri side (api.ts) mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context, FinishedEvent, StepEvent } from "../api";

const h = vi.hoisted(() => ({
  ctx: null as unknown as Context,
  step: null as null | ((e: StepEvent) => void),
  finished: null as null | ((e: FinishedEvent) => void),
}));

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    api: {
      getContext: vi.fn(async () => h.ctx),
      startInstall: vi.fn(async () => {}),
      startUpdate: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      startUninstall: vi.fn(async () => {}),
      launchApp: vi.fn(async () => {}),
      openLog: vi.fn(async () => {}),
      closeWindow: vi.fn(async () => {}),
      pickDir: vi.fn(async () => null),
      onStep: vi.fn(async (cb: (e: StepEvent) => void) => {
        h.step = cb;
        return () => {};
      }),
      onFinished: vi.fn(async (cb: (e: FinishedEvent) => void) => {
        h.finished = cb;
        return () => {};
      }),
    },
  };
});

import { api } from "../api";
import { App } from "../App";
import { RunningAppNotice } from "../components/RunningAppNotice";

function context(over: Partial<Context> = {}): Context {
  return {
    mode: "install",
    action: "fresh",
    installed_version: null,
    version: "1.0.0",
    default_dir: "C:\\Users\\u\\AppData\\Local\\ArcFall",
    dir_locked: false,
    lang: "tr",
    running: null,
    missing_components: ["ytdlp", "ffmpeg", "deno"],
    component_mb: { ytdlp: 18, ffmpeg: 210, deno: 40 },
    releases_url: null,
    ...over,
  };
}

async function show(over: Partial<Context> = {}) {
  h.ctx = context(over);
  render(<App />);
  await screen.findAllByText(/Sürüm|Version|ArcFall/);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.step = null;
  h.finished = null;
});
afterEach(cleanup);

describe("welcome", () => {
  it("welcome_hides_component_checkbox_when_nothing_missing", async () => {
    await show({ missing_components: [] });
    await screen.findByRole("button", { name: "Kur" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    cleanup();
    await show({ missing_components: ["ffmpeg", "deno"] });
    const box = await screen.findByRole("checkbox", { name: /Gerekli bileşenleri de indir \(~250 MB\)/ });
    expect((box as HTMLInputElement).checked).toBe(true);
  });

  it("welcome_shows_repair_for_same_version", async () => {
    await show({ action: "repair", installed_version: "1.0.0", dir_locked: true });
    expect(await screen.findByRole("button", { name: "Onar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Kur" })).toBeNull();
  });

  it("welcome_downgrade_requires_confirmation_text", async () => {
    await show({ action: "downgrade", installed_version: "1.2.0", dir_locked: true });
    expect(await screen.findByText("Kurulu sürüm daha yeni (1.2.0). Eski sürüme dönülsün mü?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Eski sürüme dön" })).toBeTruthy();
  });

  it("welcome_uninstall_button_only_when_installed", async () => {
    await show({ missing_components: [] });
    await screen.findByRole("button", { name: "Kur" });
    expect(screen.queryByRole("button", { name: "Kaldır" })).toBeNull();
    for (const action of ["repair", "upgrade", "downgrade"] as const) {
      cleanup();
      await show({ action, installed_version: "1.0.0", dir_locked: true });
      expect(await screen.findByRole("button", { name: "Kaldır" })).toBeTruthy();
    }
  });

  it("welcome_uninstall_opens_uninstall_and_cancel_returns_to_welcome", async () => {
    await show({ action: "repair", installed_version: "1.0.0", dir_locked: true });
    fireEvent.click(await screen.findByRole("button", { name: "Kaldır" }));
    expect(await screen.findByText("ArcFall'u kaldır")).toBeTruthy();
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const b of boxes) expect((b as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Vazgeç" }));
    expect(await screen.findByRole("button", { name: "Onar" })).toBeTruthy();
    expect(api.closeWindow).not.toHaveBeenCalled();
    expect(api.startUninstall).not.toHaveBeenCalled();
  });

  it("welcome_uninstall_runs_and_locks_close", async () => {
    await show({ action: "upgrade", installed_version: "0.9.0", dir_locked: true });
    fireEvent.click(await screen.findByRole("button", { name: "Kaldır" }));
    await screen.findByText("ArcFall'u kaldır");
    fireEvent.click(screen.getByRole("button", { name: "Kaldır" }));
    await waitFor(() =>
      expect(api.startUninstall).toHaveBeenCalledWith({ remove_settings: false, remove_components: false }),
    );
    expect((screen.getByRole("button", { name: "Kapat" }) as HTMLButtonElement).disabled).toBe(true);
    act(() => h.finished?.({ ok: true, components: [] }));
    await screen.findByText("ArcFall kaldırıldı");
  });
});

describe("running notice", () => {
  it("running_notice_pluralises_and_omits_zero", () => {
    const { rerender } = render(<RunningAppNotice lang="en" activeDownloads={1} />);
    expect(screen.getByRole("status").textContent).toContain("with 1 download running");
    rerender(<RunningAppNotice lang="en" activeDownloads={3} />);
    expect(screen.getByRole("status").textContent).toContain("with 3 downloads running");
    rerender(<RunningAppNotice lang="en" activeDownloads={0} />);
    expect(screen.getByRole("status").textContent).toBe("ArcFall is open. It will be closed when you start.");
    rerender(<RunningAppNotice lang="tr" activeDownloads={0} />);
    expect(screen.getByRole("status").textContent).toBe("ArcFall şu an açık. Başlayınca kapatılacak.");
  });
});

describe("options", () => {
  it("options_dir_disabled_when_locked", async () => {
    await show({ dir_locked: true, action: "upgrade", installed_version: "0.9.0" });
    fireEvent.click(await screen.findByRole("button", { name: "Seçenekler" }));
    expect((screen.getByRole("button", { name: "Gözat" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await show({ dir_locked: false });
    fireEvent.click(await screen.findByRole("button", { name: "Seçenekler" }));
    expect((screen.getByRole("button", { name: "Gözat" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("options_hides_all_versions_link_without_url", async () => {
    await show({ releases_url: null });
    fireEvent.click(await screen.findByRole("button", { name: "Seçenekler" }));
    expect(screen.queryByText("Tüm sürümler")).toBeNull();
    expect(screen.getByText("ArcFall özgür yazılımdır (GPL-3.0-or-later).")).toBeTruthy();
    cleanup();
    await show({ releases_url: "https://example.org/releases" });
    fireEvent.click(await screen.findByRole("button", { name: "Seçenekler" }));
    expect(screen.getByText("Tüm sürümler")).toBeTruthy();
  });
});

describe("uninstall", () => {
  it("uninstall_boxes_default_off_and_are_sent", async () => {
    await show({ mode: "uninstall", installed_version: "1.0.0", dir_locked: true });
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const b of boxes) expect((b as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Kaldır" }));
    await waitFor(() =>
      expect(api.startUninstall).toHaveBeenCalledWith({ remove_settings: false, remove_components: false }),
    );
  });
});

describe("installing", () => {
  it("installing_component_error_does_not_show_failure_screen", async () => {
    await show({ missing_components: ["ytdlp", "ffmpeg"] });
    fireEvent.click(await screen.findByRole("button", { name: "Kur" }));
    await waitFor(() => expect(api.startInstall).toHaveBeenCalled());
    expect(vi.mocked(api.startInstall).mock.calls[0][0].components).toEqual(["ytdlp", "ffmpeg"]);
    act(() => {
      h.step?.({ part: "app", state: "done" });
      h.step?.({ part: "ytdlp", state: "done" });
      h.step?.({ part: "ffmpeg", state: "error", error: "network" });
    });
    expect(await screen.findByText("Hata — ArcFall açılınca yeniden sorulacak")).toBeTruthy();
    act(() => {
      h.finished?.({
        ok: true,
        components: [
          { tool: "ytdlp", version: "2026.12.06", ok: true },
          { tool: "ffmpeg", version: null, ok: false },
        ],
      });
    });
    expect(await screen.findByText("ArcFall hazır")).toBeTruthy();
    expect(screen.getByText("Bazı bileşenler kurulamadı; ArcFall açılınca yeniden sorulacak.")).toBeTruthy();
    expect(screen.getByText("yt-dlp 2026.12.06")).toBeTruthy();
    expect(screen.queryByText("Kurulum tamamlanamadı")).toBeNull();
    expect(screen.getByRole("button", { name: "Başlat" })).toBeTruthy();
  });
});

describe("done", () => {
  it("done_shows_short_component_versions", async () => {
    await show();
    fireEvent.click(await screen.findByRole("button", { name: "Kur" }));
    await waitFor(() => expect(api.startInstall).toHaveBeenCalled());
    act(() =>
      h.finished?.({
        ok: true,
        components: [
          { tool: "ytdlp", version: "2026.12.12", ok: true },
          {
            tool: "ffmpeg",
            version: "ffmpeg version N-130525-gb9328a5bc5-20261221 Copyright (c) 2000-2026 the FFmpeg developers",
            ok: true,
          },
          { tool: "deno", version: "deno 2.9.9 (stable, release, x86_64-pc-windows-msvc)\nv8 15.8.62.23-rusty\ntypescript 6.0.3", ok: true },
        ],
      }),
    );
    const line = "yt-dlp 2026.12.12 · ffmpeg N-130525-gb9328a5bc5-20261221 · Deno 2.9.9";
    expect(await screen.findByText((_, el) => el?.tagName === "DIV" && el.textContent === line)).toBeTruthy();
  });
});

describe("close button", () => {
  const close = () => screen.getByRole("button", { name: "Kapat" }) as HTMLButtonElement;

  it("close_is_disabled_while_installing_and_enabled_when_done", async () => {
    await show({ missing_components: [] });
    expect(close().disabled).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Kur" }));
    await waitFor(() => expect(api.startInstall).toHaveBeenCalled());
    expect(close().disabled).toBe(true);
    act(() => h.finished?.({ ok: true, components: [] }));
    await screen.findByText("ArcFall hazır");
    expect(screen.getAllByRole("button", { name: "Kapat" }).every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("close_is_disabled_while_uninstalling", async () => {
    await show({ mode: "uninstall", installed_version: "1.0.0", dir_locked: true });
    fireEvent.click(await screen.findByRole("button", { name: "Kaldır" }));
    await waitFor(() => expect(api.startUninstall).toHaveBeenCalled());
    expect(close().disabled).toBe(true);
    act(() => h.finished?.({ ok: true, components: [] }));
    await screen.findByText("ArcFall kaldırıldı");
    expect(screen.getAllByRole("button", { name: "Kapat" }).every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("close_is_disabled_while_updating_and_enabled_after_a_failure", async () => {
    await show({ mode: "update", action: "upgrade", installed_version: "1.0.0", version: "1.1.0", dir_locked: true });
    await waitFor(() => expect(api.startUpdate).toHaveBeenCalled());
    expect(close().disabled).toBe(true);
    act(() => h.finished?.({ ok: false, components: [], error: "boom" }));
    await screen.findByText("Kurulum tamamlanamadı");
    expect(screen.getAllByRole("button", { name: "Kapat" }).every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe("updating", () => {
  it("updating_starts_update_after_listening_and_closes_when_done", async () => {
    await show({ mode: "update", action: "upgrade", installed_version: "1.0.0", version: "1.1.0", dir_locked: true });
    await waitFor(() => expect(api.startUpdate).toHaveBeenCalledTimes(1));
    const order = (f: unknown) => vi.mocked(f as () => void).mock.invocationCallOrder[0];
    expect(order(api.onFinished)).toBeLessThan(order(api.startUpdate));
    expect(screen.getByText("1.0.0 → 1.1.0")).toBeTruthy();
    act(() => h.finished?.({ ok: true, components: [] }));
    await waitFor(() => expect(api.closeWindow).toHaveBeenCalled());
  });
});
