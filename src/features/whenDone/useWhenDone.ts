// Wires the timer to the app: the download list feeds the store, Rust's ticks and result come back.
import { useEffect, useRef } from "react";
import { ipc } from "../../lib/ipc";
import type { DownloadItem } from "../../types";
import type { GateView } from "../../lib/ipc/types";
import { isQueueRunning } from "../dependencies/dependencyModel";
import { holdOf } from "../startSchedule/scheduleModel";
import { useStartScheduleStore } from "../startSchedule/useStartScheduleStore";
import { useWhenDoneStore } from "./useWhenDoneStore";

type PushNotification = (n: { id?: string; message: string; type: "success" | "error" | "warning"; durationMs?: number }) => void;

// The queue usually ends while nobody is at the computer: the failure notice stays until closed
// (the default error toast fades in 2 s).
const FAILED_NOTICE_MS = 24 * 60 * 60 * 1000;

const pushFailed = (pushNotification: PushNotification, t: (key: string) => string) =>
  pushNotification({
    id: "when-done-failed",
    message: t("notification.messages.whenDone.failed"),
    type: "error",
    durationMs: FAILED_NOTICE_MS
  });

type RunItem = Pick<DownloadItem, "id" | "status" | "paused">;

// Steps before the start gate is asked: with the gate closed such a card only turns into a
// waiting one, so counting it would make "the queue ran, then finished" out of a link just added.
const BEFORE_GATE = new Set(["metadata", "pending", "started"]);

/** The queue is running right now (the timer button passes it to the store). Work the start
 *  schedule holds back does not count: "when downloads finish" means the ones running now. */
export const isRunning = (items: RunItem[], gate: GateView) =>
  isQueueRunning(
    items
      .filter(i => holdOf(i, gate) === null)
      .filter(i => gate.open || !BEFORE_GATE.has(i.status) || gate.startNow.includes(i.id))
      .map(i => i.status)
  );

export function useWhenDone({
  items,
  pushNotification,
  t
}: {
  items: RunItem[];
  pushNotification: PushNotification;
  t: (key: string) => string;
}) {
  const gate = useStartScheduleStore(s => s.gate);
  const running = isRunning(items, gate);
  useEffect(() => {
    useWhenDoneStore.getState().observe(running);
  }, [running]);

  const failures = useWhenDoneStore(s => s.failures);
  const seenFailures = useRef(failures);
  useEffect(() => {
    if (failures === seenFailures.current) return;
    seenFailures.current = failures;
    pushFailed(pushNotification, t);
  }, [failures, pushNotification, t]);

  useEffect(() => {
    const offTick = ipc.onWhenDoneTick(p => useWhenDoneStore.getState().tick(p.remaining));
    const offResult = ipc.onWhenDoneResult(p => {
      useWhenDoneStore.getState().finished();
      if (!p.ok) pushFailed(pushNotification, t);
    });
    const offExpired = ipc.onWhenDoneExpired(() => {
      useWhenDoneStore.getState().expired();
      pushNotification({
        id: "when-done-expired",
        message: t("notification.messages.whenDone.expired"),
        type: "warning",
        durationMs: FAILED_NOTICE_MS
      });
    });
    return () => {
      offTick();
      offResult();
      offExpired();
    };
  }, [pushNotification, t]);
}
