// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../hooks/useI18n", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "turkish" })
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

const { TimerButton } = await import("./TimerButton");
const { useWhenDoneStore } = await import("../../../features/whenDone/useWhenDoneStore");
const { useStartScheduleStore } = await import("../../../features/startSchedule/useStartScheduleStore");
const { DEFAULT_SCHEDULE } = await import("../../../features/startSchedule/scheduleModel");

const NOW = new Date(2026, 11, 27, 20, 47).getTime();
const button = () => screen.getByRole("button", { name: /timer\./ });
const text = () => document.querySelector("[data-timer-text]")?.getAttribute("data-timer-text") ?? null;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  useWhenDoneStore.getState().finished();
  useWhenDoneStore.setState({ when: { kind: "queue" } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TimerButton", () => {
  it("off: no text, the plain tooltip, not in the accent colour", () => {
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(text()).toBeNull();
    expect(button().getAttribute("title")).toBe("timer.tip.off");
    expect(button().className).not.toContain("--accent");
  });

  it("a timed timer shows the minutes left, in the accent colour, and counts down", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 }, deadlineMs: NOW + 45 * 60_000 });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(text()).toBe("45 timer.unit.min");
    expect(button().className).toContain("text-[var(--accent)]");
    expect(button().getAttribute("title")).toBe("timer.tip.timed.sleep");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(text()).toBe("44 timer.unit.min");
  });

  it("the last 60 seconds turn amber", () => {
    useWhenDoneStore.setState({
      choice: "sleep",
      when: { kind: "minutes", minutes: 45 },
      deadlineMs: NOW + 38_000,
      counting: true,
      remaining: 38
    });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(text()).toBe("38 timer.unit.sec");
    expect(button().className).toContain("text-[var(--timer-warn)]");
  });

  it("'when downloads finish' shows no number before its countdown", () => {
    useWhenDoneStore.setState({ choice: "shutdown", when: { kind: "queue" } });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(text()).toBeNull();
    expect(button().className).toContain("text-[var(--accent)]");
    expect(button().getAttribute("title")).toBe("timer.tip.queue.shutdown");
  });

  it("the panel closes when the 60-second countdown begins: the countdown window is in charge", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "queue" } });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    act(() => button().click());
    expect(screen.getByRole("dialog")).toBeTruthy();
    act(() => useWhenDoneStore.setState({ counting: true, remaining: 60 }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // It still opens on a click, for Off.
    act(() => button().click());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("keeps a fixed width: every longest form of both languages sits hidden underneath", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 }, deadlineMs: NOW + 45 * 60_000 });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    const sizer = document.querySelector("[data-timer-sizer]")!;
    expect(sizer.getAttribute("aria-hidden")).toBe("true");
    expect(sizer.className).toContain("invisible");
    expect(Array.from(sizer.children).map(c => c.textContent)).toEqual(["23:59", "59 dk", "59 sn", "59 min", "59 s"]);
  });

  it("rolls each character, but not under reduced motion", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "minutes", minutes: 45 }, deadlineMs: NOW + 45 * 60_000 });
    const { unmount } = render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(document.querySelectorAll("[data-roll]").length).toBeGreaterThan(0);
    unmount();
    render(<TimerButton queueRunning={false} reduceMotion={true} />);
    expect(document.querySelectorAll("[data-roll]").length).toBe(0);
    expect(text()).toBe("45 timer.unit.min");
  });
});

describe("TimerButton and the start schedule", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    useWhenDoneStore.getState().finished();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useStartScheduleStore.setState({ schedule: DEFAULT_SCHEDULE });
  });

  it("a daily schedule lights the stopwatch even with the when-done timer off, and says so", () => {
    useStartScheduleStore.setState({ schedule: { ...DEFAULT_SCHEDULE, mode: "daily" } });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    const b = screen.getByRole("button", { name: /schedule\./ });
    expect(b.className).toContain("text-[var(--accent)]");
    expect(b.getAttribute("title")).toContain("schedule.sentence.daily");
  });

  it("a set when-done timer and a schedule share the tooltip", () => {
    useWhenDoneStore.setState({ choice: "sleep", when: { kind: "queue" } });
    useStartScheduleStore.setState({ schedule: { ...DEFAULT_SCHEDULE, mode: "daily" } });
    render(<TimerButton queueRunning={false} reduceMotion={false} />);
    expect(button().getAttribute("title")).toMatch(/^timer\.tip\.queue\.sleep · schedule\.sentence\.daily/);
  });
});
