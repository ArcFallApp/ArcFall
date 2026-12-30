// Screen 5: the passive update. Logo, title, versions and a bar; no buttons. Rust runs the
// update once this screen listens; it follows the events and closes the window when done.
import { useEffect, useRef, useState } from "react";
import { ArcFallGlyph } from "@app/components/brand/ArcFallLoader";
import { api, type Context, type FinishedEvent } from "../api";
import { t, type Lang } from "../i18n";
import { Done } from "./Done";

export function Updating({ lang, ctx, onBusy }: { lang: Lang; ctx: Context; onBusy?: (busy: boolean) => void }) {
  const [pct, setPct] = useState<number | null>(null);
  const [failed, setFailed] = useState<FinishedEvent | null>(null);
  // Started once, even when React re-runs the effect (StrictMode).
  const started = useRef(false);

  // Busy from the start (the update begins on its own) until it fails; on success the window closes.
  useEffect(() => {
    onBusy?.(failed === null);
  }, [failed, onBusy]);

  useEffect(() => {
    const offs = [
      api.onStep((e) => {
        if (e.part !== "app") return;
        if (e.state === "done") setPct(100);
        else if (e.total) setPct(Math.round(((e.received ?? 0) / e.total) * 100));
      }),
      api.onFinished((e) => {
        if (e.ok) void api.closeWindow();
        else setFailed(e);
      }),
    ];
    let alive = true;
    void Promise.all(offs).then(() => {
      if (!alive || started.current) return;
      started.current = true;
      api.startUpdate().catch((e) => setFailed({ ok: false, components: [], error: String(e) }));
    });
    return () => {
      alive = false;
      offs.forEach((p) => void p.then((off) => off()));
    };
  }, []);

  if (failed) return <Done lang={lang} result={failed} />;
  return (
    <div className="flex h-full flex-col items-center justify-center pb-10">
      <ArcFallGlyph size={84} label="ArcFall" className="text-[var(--accent)] drop-shadow-[0_0_26px_rgb(var(--accent-rgb)/.55)]" />
      <div className="mt-4 text-[22px] font-bold text-white">{t(lang, "updating.title")}</div>
      <div className="mt-1.5 text-[12.5px] text-gray-400">
        {ctx.installed_version ? `${ctx.installed_version} → ${ctx.version}` : ctx.version}
      </div>
      <div role="progressbar" className="mt-6 h-1.5 w-[300px] overflow-hidden rounded-md bg-[var(--line-soft)]">
        <i
          className={`block h-full bg-gradient-to-r from-[var(--accent)] to-[var(--accent-2)] ${pct === null ? "w-1/3 animate-pulse" : ""}`}
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
