import { useEffect, useMemo, useState } from "react";
import type { IpcDebugState } from "../types";

const EMPTY_STATE: IpcDebugState = {
  trustedIds: [],
  blockedAttempts: [],
  channelCounters: {},
  renderer: {
    windowId: null,
    trusted: false,
  },
};

const toPrettyJson = (value: unknown) => JSON.stringify(value, null, 2);

export function IpcDebugPanel() {
  // Defense-in-depth: this panel is already gated externally (route guard in
  // main.tsx, dev-only lazy import, preload gating, main-process IPC channel
  // gating). This internal check is a fifth layer so the component still
  // refuses to render if it's ever reached from a non-dev-gated code path.
  if (!import.meta.env.DEV) {
    return null;
  }

  const [snapshot, setSnapshot] = useState<IpcDebugState>(EMPTY_STATE);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let intervalId: number | undefined;

    const poll = async () => {
      const getIpcDebugState = window.arcfallAPI?.getIpcDebugState;
      if (!getIpcDebugState) {
        if (!stopped) {
          setError("IPC debug endpoint is unavailable.");
          setSnapshot(EMPTY_STATE);
          if (intervalId !== undefined) {
            window.clearInterval(intervalId);
            intervalId = undefined;
          }
        }
        return;
      }

      try {
        const next = await getIpcDebugState();
        if (stopped) return;
        if (next) {
          setSnapshot(next);
          setError(null);
        } else {
          setSnapshot(EMPTY_STATE);
        }
      } catch (err) {
        if (stopped) return;
        setError(err instanceof Error ? err.message : String(err));
      }
    };

    void poll();
    intervalId = window.setInterval(() => {
      void poll();
    }, 1000);

    return () => {
      stopped = true;
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  const fullJson = useMemo(() => toPrettyJson(snapshot), [snapshot]);
  const lastBlockedAttempt = useMemo(() => {
    if (!snapshot.blockedAttempts.length) return null;
    return snapshot.blockedAttempts[snapshot.blockedAttempts.length - 1];
  }, [snapshot.blockedAttempts]);

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <h1 className="text-xl font-semibold">IPC Debug Panel</h1>
        <p className="text-sm text-zinc-400">Polling every 1000ms.</p>
        {error ? (
          <p className="rounded border border-[var(--err-line)] bg-[var(--err-bg)] px-3 py-2 text-sm text-[var(--err-soft)]">
            {error}
          </p>
        ) : null}

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Current Renderer</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{toPrettyJson(snapshot.renderer)}</pre>
        </section>

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Trusted IDs</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{toPrettyJson(snapshot.trustedIds)}</pre>
        </section>

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Last Blocked Attempt</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{toPrettyJson(lastBlockedAttempt)}</pre>
        </section>

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Blocked Attempts</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{toPrettyJson(snapshot.blockedAttempts)}</pre>
        </section>

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Channel Counters</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{toPrettyJson(snapshot.channelCounters)}</pre>
        </section>

        <section className="rounded border border-zinc-800 bg-zinc-900/80 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Full Snapshot</h2>
          <pre className="overflow-x-auto text-xs text-zinc-100">{fullJson}</pre>
        </section>
      </div>
    </main>
  );
}
