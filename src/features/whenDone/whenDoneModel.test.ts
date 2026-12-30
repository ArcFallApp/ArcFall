import { describe, expect, it } from "vitest";
import { nextWhenDone, type WhenDoneState } from "./whenDoneModel";

const state = (over: Partial<WhenDoneState> = {}): WhenDoneState => ({
  choice: "sleep",
  sawRunning: false,
  counting: false,
  ...over
});

describe("nextWhenDone", () => {
  it("does nothing while the choice is none", () => {
    for (const running of [true, false]) {
      const next = nextWhenDone(state({ choice: "none", sawRunning: true }), running);
      expect(next.effect).toBeNull();
    }
  });

  it("waits for a download to start when nothing ran since the choice", () => {
    const next = nextWhenDone(state(), false);
    expect(next.effect).toBeNull();
    expect(next.state.counting).toBe(false);
  });

  it("remembers that the queue ran", () => {
    const next = nextWhenDone(state(), true);
    expect(next.effect).toBeNull();
    expect(next.state.sawRunning).toBe(true);
  });

  it("starts the countdown once the queue it saw running stops", () => {
    const next = nextWhenDone(state({ sawRunning: true }), false);
    expect(next.effect).toBe("start");
    expect(next.state.counting).toBe(true);
  });

  it("does not start a second countdown while one runs", () => {
    const next = nextWhenDone(state({ sawRunning: true, counting: true }), false);
    expect(next.effect).toBeNull();
    expect(next.state.counting).toBe(true);
  });

  it("cancels the countdown but keeps the choice when a download starts", () => {
    const next = nextWhenDone(state({ sawRunning: true, counting: true }), true);
    expect(next.effect).toBe("cancel");
    expect(next.state).toEqual({ choice: "sleep", sawRunning: true, counting: false });
  });
});
