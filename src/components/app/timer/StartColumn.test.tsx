// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMock = vi.hoisted(() => ({
  startScheduleTrayHintShown: vi.fn(async () => null),
  startScheduleSet: vi.fn(),
  downloadStartNow: vi.fn()
}));
vi.mock("../../../lib/ipc", () => ({ ipc: ipcMock }));

const { StartColumn } = await import("./StartColumn");
const { useStartScheduleStore } = await import("../../../features/startSchedule/useStartScheduleStore");
const { DEFAULT_SCHEDULE } = await import("../../../features/startSchedule/scheduleModel");
const { useMenuStore } = await import("../../../store/useMenu");
const { useSettingsStore } = await import("../../../features/settings/useSettingsStore");

const update = vi.fn(async (patch: object) => {
  useStartScheduleStore.setState(s => ({ schedule: { ...s.schedule, ...patch } }));
  return true;
});
const updateApp = vi.fn(async () => true);
const setSchedule = (over: object) => useStartScheduleStore.setState({ schedule: { ...DEFAULT_SCHEDULE, ...over } });
const closeToTray = (on: boolean) =>
  useSettingsStore.setState({ view: { app: { closeToTray: on }, profiles: [] } as never, updateApp } as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 18, 40).getTime() });
  useMenuStore.setState({ language: "turkish" });
  useStartScheduleStore.setState({ schedule: DEFAULT_SCHEDULE, error: null, update });
  closeToTray(false);
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const card = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

describe("StartColumn", () => {
  it("a mode button asks to change the mode", () => {
    closeToTray(true);
    render(<StartColumn />);
    fireEvent.click(screen.getByRole("radio", { name: "Bir kez" }));
    expect(update).toHaveBeenCalledWith({ mode: "once" });
  });

  it("'Bir kez' shows one time card only", () => {
    setSchedule({ mode: "once" });
    render(<StartColumn />);
    expect(card("BAŞLA").textContent).toContain("02:00");
    expect(screen.queryByRole("button", { name: /^DUR/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pt" })).toBeNull();
  });

  it("typing a time and Enter saves it", () => {
    setSchedule({ mode: "once" });
    render(<StartColumn />);
    fireEvent.click(card("BAŞLA"));
    const box = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "2:30" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(update).toHaveBeenCalledWith({ onceMin: 150 });
  });

  it("↑ adds a minute, Shift+↑ a quarter", () => {
    setSchedule({ mode: "daily" });
    render(<StartColumn />);
    fireEvent.keyDown(card("BAŞLA"), { key: "ArrowUp" });
    expect(update).toHaveBeenLastCalledWith({ startMin: 61 });
    fireEvent.keyDown(card("DUR"), { key: "ArrowUp", shiftKey: true });
    expect(update).toHaveBeenLastCalledWith({ endMin: 435 });
  });

  it("an impossible time says so and saves nothing", () => {
    setSchedule({ mode: "once" });
    render(<StartColumn />);
    fireEvent.click(card("BAŞLA"));
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "24:00" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText("00:00 ile 23:59 arasında bir saat yaz.")).toBeTruthy();
  });

  it("the last chosen day cannot be turned off", () => {
    setSchedule({ mode: "daily", days: 1 });
    render(<StartColumn />);
    expect((screen.getByRole("button", { name: "Pt" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Sa" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sa" }));
    expect(update).toHaveBeenCalledWith({ days: 3 });
  });

  it("the pause box names the stop time", () => {
    setSchedule({ mode: "daily" });
    render(<StartColumn />);
    expect(screen.getByRole("checkbox", { name: "07:00'de süren indirmeyi duraklat" })).toBeTruthy();
    act(() => setSchedule({ mode: "daily", endMin: 360 }));
    expect(screen.getByRole("checkbox", { name: "06:00'da süren indirmeyi duraklat" })).toBeTruthy();
  });

  it("the first time off 'Hemen', offers the tray once", async () => {
    render(<StartColumn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Her gün" }));
    });
    expect(screen.getByText(/Zamanlama ancak ArcFall açıkken çalışır/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Evet" }));
    });
    expect(updateApp).toHaveBeenCalledWith({ closeToTray: true });
    expect(ipcMock.startScheduleTrayHintShown).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Hemen" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Her gün" }));
    });
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();
  });

  it("does not offer the tray when the window already goes there", async () => {
    closeToTray(true);
    render(<StartColumn />);
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Her gün" }));
    });
    expect(screen.queryByRole("button", { name: "Evet" })).toBeNull();
  });
});
