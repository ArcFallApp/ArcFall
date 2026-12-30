// The start schedule as the panel and the cards see it: the saved setting and the download
// manager's gate. Rust owns both; this store mirrors them and asks Rust to change them.
import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import type { GateView, StartSchedule } from "../../lib/ipc/types";
import { DEFAULT_SCHEDULE } from "./scheduleModel";

const REASONS = ["same", "noDays", "range"];

// Bumped by every newer word on the setting / the gate (a saved change, a Rust event). The first
// load's answer may arrive after one of those: it then keeps the newer value instead of its own.
let scheduleSeq = 0;
let gateSeq = 0;

type StartScheduleStore = {
  schedule: StartSchedule;
  gate: GateView;
  loaded: boolean;
  /** A translation key for the last refused change, or null. */
  error: string | null;
  load: () => Promise<void>;
  /** Not optimistic: shows what Rust saved. False when it was refused. */
  update: (patch: Partial<StartSchedule>) => Promise<boolean>;
  startNow: (id: string) => Promise<void>;
};

export const useStartScheduleStore = create<StartScheduleStore>((set, get) => ({
  schedule: DEFAULT_SCHEDULE,
  gate: { open: true, opensAtMs: null, startNow: [], schedulePaused: [] },
  loaded: false,
  error: null,
  load: async () => {
    try {
      const seen = { schedule: scheduleSeq, gate: gateSeq };
      const [schedule, gate] = await Promise.all([ipc.startScheduleGet(), ipc.downloadGateGet()]);
      set({
        ...(seen.schedule === scheduleSeq ? { schedule } : {}),
        ...(seen.gate === gateSeq ? { gate } : {}),
        loaded: true
      });
    } catch {
      // The defaults stay: downloads start at once, as before the schedule existed.
    }
  },
  update: async patch => {
    try {
      const schedule = await ipc.startScheduleSet({ ...get().schedule, ...patch });
      scheduleSeq++;
      set({ schedule, error: null });
      return true;
    } catch (err) {
      set({ error: `schedule.error.${typeof err === "string" && REASONS.includes(err) ? err : "save"}` });
      return false;
    }
  },
  startNow: async id => {
    try {
      await ipc.downloadStartNow({ id });
    } catch {
      // The card keeps waiting; the gate event says what actually happened.
    }
  }
}));

/** Loads once and follows Rust's gate and schedule events; returns the unsubscribe. */
export function startScheduleSync(): () => void {
  const stopGate = ipc.onGate(gate => {
    gateSeq++;
    useStartScheduleStore.setState({ gate });
  });
  const stopChanged = ipc.onScheduleChanged(schedule => {
    scheduleSeq++;
    useStartScheduleStore.setState({ schedule });
  });
  void useStartScheduleStore.getState().load();
  return () => {
    stopGate();
    stopChanged();
  };
}
