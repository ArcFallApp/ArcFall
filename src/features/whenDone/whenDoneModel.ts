// "When done: Sleep / Shut down" — when the finished queue arms Rust's countdown.
import type { PowerAction } from "../../lib/ipc/types";

export type WhenDoneChoice = "none" | PowerAction;

export type WhenDoneState = {
  choice: WhenDoneChoice;
  /** The queue ran since the choice was made (a finished queue only counts after that). */
  sawRunning: boolean;
  /** Rust's countdown is running. */
  counting: boolean;
};

export type WhenDoneEffect = "start" | "cancel" | null;

/** Next state for the queue's `running` flag, and what to ask Rust for. */
export function nextWhenDone(s: WhenDoneState, running: boolean): { state: WhenDoneState; effect: WhenDoneEffect } {
  if (s.choice === "none") return { state: s, effect: null };
  if (running) {
    // A download started during the countdown: stop counting, keep the choice for the next finish.
    if (s.counting) return { state: { ...s, sawRunning: true, counting: false }, effect: "cancel" };
    return { state: s.sawRunning ? s : { ...s, sawRunning: true }, effect: null };
  }
  if (s.sawRunning && !s.counting) return { state: { ...s, counting: true }, effect: "start" };
  return { state: s, effect: null };
}
