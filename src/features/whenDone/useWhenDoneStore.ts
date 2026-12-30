// The top-bar timer lives only in memory: it is for this one session and is never saved, so a
// restart is back to Off.
import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import { nextWhenDone, type WhenDoneChoice } from "./whenDoneModel";
import type { TimerWhen } from "./timerModel";

type WhenDoneStore = {
  /** The action; "none" = Off. */
  choice: WhenDoneChoice;
  /** The last length picked this session, kept while Off; first "when downloads finish". */
  when: TimerWhen;
  /** A timed timer's end (ms since the epoch) as Rust set it; null otherwise. */
  deadlineMs: number | null;
  sawRunning: boolean;
  counting: boolean;
  /** Seconds left on Rust's countdown; null while none runs; 0 = the action is under way (Rust took
   *  it: "Do it now" or the countdown's end), past cancelling, until `finished`. */
  remaining: number | null;
  /** Counts the times Rust refused or could not be reached (start, "Do it now"); the app shows a
   *  notice on each. */
  failures: number;
  /** Off / Sleep / Shut down; `running` = the queue is running right now. */
  setAction: (choice: WhenDoneChoice, running: boolean) => void;
  /** A length from the panel; sets the timer at once when an action is on. */
  setWhen: (when: TimerWhen, running: boolean) => void;
  /** Called whenever the queue's running state may have changed ("when downloads finish" only). */
  observe: (running: boolean) => void;
  tick: (remaining: number) => void;
  /** "Cancel" in the countdown: stops it and turns the timer off. */
  userCancel: () => void;
  doNow: () => void;
  /** The action ran (or failed): back to Off; the length is kept. */
  finished: () => void;
  /** The timer ran out while the machine slept and Rust dropped it. */
  expired: () => void;
};

const cancelRust = () => void ipc.whenDoneCancel().catch(() => {});

type Get = () => Pick<WhenDoneStore, "remaining">;
const acting = (get: Get) => get().remaining === 0;

// Every arm or cancel takes a new number; an answer from Rust for an older one is dropped.
let armSeq = 0;

/** Nothing will happen: back to Off and tell the user. */
const fail = () => {
  const { finished, failures } = useWhenDoneStore.getState();
  finished();
  useWhenDoneStore.setState({ failures: failures + 1 });
};

export const useWhenDoneStore = create<WhenDoneStore>((set, get) => {
  /** Rust holds something to cancel: a timed timer or a running countdown. */
  const rustBusy = () => get().counting || get().deadlineMs !== null || get().when.kind === "minutes";

  const arm = (choice: WhenDoneChoice, when: TimerWhen, running: boolean) => {
    const seq = ++armSeq;
    if (choice === "none") {
      if (rustBusy() && get().choice !== "none") cancelRust();
      set({ choice, when, sawRunning: false, counting: false, remaining: null, deadlineMs: null });
      return;
    }
    if (when.kind === "queue") {
      if (get().choice !== "none" && rustBusy()) cancelRust();
      set({ choice, when, sawRunning: running, counting: false, remaining: null, deadlineMs: null });
      return;
    }
    set({ choice, when, sawRunning: false, counting: false, remaining: null, deadlineMs: null });
    const failed = () => {
      if (seq === armSeq && !acting(get)) fail();
    };
    void ipc
      .timerStart({ action: choice, minutes: when.minutes })
      .then(deadlineMs => {
        if (seq !== armSeq) return;
        if (deadlineMs === null) failed();
        else set({ deadlineMs });
      })
      .catch(failed);
  };

  return {
    choice: "none",
    when: { kind: "queue" },
    deadlineMs: null,
    sawRunning: false,
    counting: false,
    remaining: null,
    failures: 0,
    setAction: (choice, running) => {
      if (acting(get)) return;
      const { choice: was, when } = get();
      if (choice === was) return;
      // Sleep <-> Shut down on a set timer or a running countdown: same end, only the action.
      if (choice !== "none" && was !== "none" && (when.kind === "minutes" || get().counting)) {
        set({ choice });
        // `false`: Rust holds nothing to change, its action is already under way: that is the
        // old one, so show it again (unless another pick came since).
        void ipc
          .timerSetAction({ action: choice })
          .then(ok => {
            if (!ok && get().choice === choice) set({ choice: was });
          })
          .catch(() => {});
        return;
      }
      if (choice !== "none" && was !== "none") {
        set({ choice });
        return;
      }
      arm(choice, when, running);
    },
    setWhen: (when, running) => {
      if (acting(get)) return;
      const { choice } = get();
      if (choice === "none") {
        set({ when });
        return;
      }
      // Already waiting on the queue (or counting down after it): picking it again would drop
      // the countdown and wait for a queue that has already finished.
      if (when.kind === "queue" && get().when.kind === "queue") return;
      arm(choice, when, running);
    },
    observe: running => {
      if (acting(get) || get().when.kind !== "queue") return;
      const { choice, sawRunning, counting } = get();
      const { state, effect } = nextWhenDone({ choice, sawRunning, counting }, running);
      set(effect === "cancel" ? { ...state, remaining: null } : state);
      if (effect === "start" && state.choice !== "none") {
        // Nothing would happen at the end of the queue: say so instead of keeping the mark.
        const failed = () => {
          if (!get().counting || acting(get)) return;
          fail();
        };
        void ipc
          .whenDoneStart({ action: state.choice })
          .then(ok => {
            if (!ok) failed();
          })
          .catch(failed);
      } else if (effect === "cancel") {
        cancelRust();
      }
    },
    tick: remaining => {
      const { counting, choice, when } = get();
      // A timed timer's countdown is started by Rust itself.
      if (counting || (choice !== "none" && when.kind === "minutes")) set({ counting: true, remaining });
      // Rust counts down something this window does not show (a reloaded page, a cancel Rust ran
      // before an older start): stop it, or the machine would act with no warning on screen. A
      // late tick after Cancel only repeats a harmless cancel; 0 is past cancelling.
      else if (remaining > 0) cancelRust();
    },
    userCancel: () => {
      if (acting(get)) return;
      cancelRust();
      get().finished();
    },
    doNow: () => {
      if (!get().counting || acting(get)) return;
      set({ remaining: 0 });
      // `false` means Rust already took the action (its result is on the way); an error means it
      // never heard: without this the window would wait on "under way" for ever.
      void ipc.whenDoneNow().catch(() => {
        if (acting(get)) fail();
      });
    },
    finished: () => {
      armSeq++;
      set({ choice: "none", sawRunning: false, counting: false, remaining: null, deadlineMs: null });
    },
    expired: () => get().finished()
  };
});
