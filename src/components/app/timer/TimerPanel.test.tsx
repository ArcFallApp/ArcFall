// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";

vi.mock("../../../hooks/useI18n", () => ({
  useI18n: () => ({
    t: (key: string) =>
      (({ "timer.unit.min": "dk", "timer.unit.hour": "sa", "common.dateLocale": "tr-TR",
         "timer.status.timed.sleep": "{duration} sonra ({time}) bilgisayar uyuyacak." }) as Record<string, string>)[key] ?? key,
    lang: "turkish"
  })
}));
vi.mock("../../../lib/ipc", () => ({
  ipc: {
    whenDoneStart: vi.fn(async () => true),
    whenDoneCancel: vi.fn(async () => true),
    whenDoneNow: vi.fn(async () => true),
    timerStart: vi.fn(async () => null),
    timerSetAction: vi.fn(async () => true)
  }
}));

const { TimerPanel } = await import("./TimerPanel");
const { useWhenDoneStore } = await import("../../../features/whenDone/useWhenDoneStore");
const { useStartScheduleStore } = await import("../../../features/startSchedule/useStartScheduleStore");
const { DEFAULT_SCHEDULE } = await import("../../../features/startSchedule/scheduleModel");

const NOW = new Date(2026, 11, 27, 20, 47).getTime();
const store = () => useWhenDoneStore.getState();
const setAction = vi.fn();
const setWhen = vi.fn();
const panel = (props: { queueRunning?: boolean; onClose?: () => void } = {}) =>
  render(<TimerPanel queueRunning={props.queueRunning ?? false} onClose={props.onClose ?? (() => {})} anchorRef={createRef()} />);
const row = (name: string) => screen.getByRole("menuitemradio", { name });
const custom = () => screen.getByRole("textbox") as HTMLInputElement;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  store().finished();
  useWhenDoneStore.setState({ when: { kind: "queue" }, setAction, setWhen });
  setAction.mockClear();
  setWhen.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TimerPanel", () => {
  it("off: the list is greyed and inert, the sentence says off", () => {
    panel();
    const list = screen.getByRole("group", { name: "timer.when" });
    expect(list.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row("timer.when.m30"));
    expect(setWhen).not.toHaveBeenCalled();
    expect(screen.getByText("timer.status.off")).toBeTruthy();
  });

  it("Sleep turns the timer on with the queue's running state", () => {
    panel({ queueRunning: true });
    fireEvent.click(screen.getByRole("radio", { name: "timer.action.sleep" }));
    expect(setAction).toHaveBeenCalledWith("sleep", true);
  });

  it("the remembered length is the marked row (first 'when downloads finish')", () => {
    useWhenDoneStore.setState({ choice: "sleep" });
    panel();
    expect(row("timer.when.queue").getAttribute("aria-checked")).toBe("true");
    expect(row("timer.when.m30").getAttribute("aria-checked")).toBe("false");
  });

  it("a preset sets that many minutes, and is marked", () => {
    useWhenDoneStore.setState({ choice: "sleep" });
    const { rerender } = panel();
    fireEvent.click(row("timer.when.m30"));
    expect(setWhen).toHaveBeenCalledWith({ kind: "minutes", minutes: 30 }, false);
    useWhenDoneStore.setState({ when: { kind: "minutes", minutes: 30 } });
    rerender(<TimerPanel queueRunning={false} onClose={() => {}} anchorRef={createRef()} />);
    expect(row("timer.when.m30").getAttribute("aria-checked")).toBe("true");
  });

  it("the custom box sets on Enter or on leaving it, not on each key", () => {
    useWhenDoneStore.setState({ choice: "shutdown" });
    panel();
    fireEvent.change(custom(), { target: { value: "45" } });
    expect(setWhen).not.toHaveBeenCalled();
    fireEvent.keyDown(custom(), { key: "Enter" });
    expect(setWhen).toHaveBeenCalledWith({ kind: "minutes", minutes: 45 }, false);
    setWhen.mockClear();
    fireEvent.change(custom(), { target: { value: "50" } });
    fireEvent.blur(custom());
    expect(setWhen).toHaveBeenCalledWith({ kind: "minutes", minutes: 50 }, false);
  });

  it("a click outside sets the typed length before the panel closes (blur never comes)", () => {
    useWhenDoneStore.setState({ choice: "sleep" });
    const onClose = vi.fn();
    panel({ onClose });
    fireEvent.change(custom(), { target: { value: "45" } });
    fireEvent.mouseDown(document.body);
    expect(setWhen).toHaveBeenCalledWith({ kind: "minutes", minutes: 45 }, false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("an invalid custom length is not set and says why", () => {
    useWhenDoneStore.setState({ choice: "sleep" });
    panel();
    fireEvent.change(custom(), { target: { value: "0" } });
    fireEvent.keyDown(custom(), { key: "Enter" });
    expect(setWhen).not.toHaveBeenCalled();
    expect(screen.getByText("timer.custom.invalid")).toBeTruthy();
  });

  it("a length that is no preset marks the custom row with its value", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 } });
    panel();
    expect(custom().value).toBe("45");
    expect(screen.getByRole("menuitemradio", { name: /timer\.custom/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("picking a preset empties the box, so leaving it later does not bring the old length back", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 } });
    const { rerender } = panel();
    useWhenDoneStore.setState({ when: { kind: "minutes", minutes: 30 } });
    rerender(<TimerPanel queueRunning={false} onClose={() => {}} anchorRef={createRef()} />);
    expect(custom().value).toBe("");
    fireEvent.focus(custom());
    fireEvent.blur(custom());
    expect(setWhen).not.toHaveBeenCalled();
  });

  it("a timed timer's sentence says how long and when", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 }, deadlineMs: NOW + 45 * 60_000 });
    panel();
    expect(screen.getByText("45 dk sonra (21:32) bilgisayar uyuyacak.")).toBeTruthy();
  });

  it("Escape and a click outside close it", () => {
    const onClose = vi.fn();
    panel({ onClose });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("TimerPanel with the start column", () => {
  afterEach(() => useStartScheduleStore.setState({ schedule: DEFAULT_SCHEDULE }));

  it("the sentence joins the start part and the when-done part, then the stay-awake note", () => {
    useStartScheduleStore.setState({ schedule: { ...DEFAULT_SCHEDULE, mode: "daily" } });
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "queue" } });
    panel();
    const text = document.querySelector("[data-timer-sentence]")?.textContent ?? "";
    expect(text.indexOf("schedule.sentence.daily")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("timer.status.queue.sleep")).toBeGreaterThan(text.indexOf("schedule.sentence.daily"));
    expect(text).toContain("schedule.awake");
  });

  it("Escape while typing a time gives the time up but leaves the panel open", () => {
    useStartScheduleStore.setState({ schedule: { ...DEFAULT_SCHEDULE, mode: "once" } });
    const onClose = vi.fn();
    panel({ onClose });
    fireEvent.click(screen.getByRole("button", { name: /^schedule\.start/ }));
    fireEvent.keyDown(screen.getAllByRole("textbox")[0], { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^schedule\.start/ })).toBeTruthy();
  });
});
