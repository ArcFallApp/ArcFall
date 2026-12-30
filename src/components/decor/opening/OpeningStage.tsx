import { useEffect, useMemo, useRef, useState } from "react";
import { useDayDecor } from "../../../features/decor/useDayDecor";
import { useDecorMoments } from "../../../features/decor/useDecorMoments";
import { canvasMeasure, Typewriter } from "./Typewriter";
import { SignaturePen, signatureHeight } from "./SignaturePen";
import { loadOpeningFont } from "./openingFont";
import { SOZ_LINES } from "./typeSchedule";

const SIZE = 30;
const GAP = 42;
const SIG_W = 250;
const SIG_GAP = 16;
const SIG_OFF = 20;
export const HERO_OUT_MS = 1100;
export const HERO_BACK_MS = 1500;
export const QUIET_BACK_MS = 900;
export const QUICK_MS = 600;
const FADE_OUT_MS = 1300;
const QUICK_FADE_MS = 400;

type Phase = "wait" | "type" | "sign" | "hold";

/**
 * The 29 October / 23 April opening over the empty screen: Türük fades, the words are typed,
 * (29 October) the signature is written, they hold, fade, and Türük comes back. Never takes a
 * click; a click or a key anywhere ends it softly.
 */
export function OpeningStage() {
  const opening = useDecorMoments(s => s.opening);
  const kind = opening?.kind ?? null;
  const decor = useDayDecor();
  // Reduce motion (the app's or the system's) switched on mid-opening stops it too.
  const stillToday = !!decor && decor.motion && decor.opening === kind;

  // The day's opening going away or motion reduced ends it at once. Türük leaving the screen (the
  // queue filled) is the trigger's to end: a clear on unmount here would also fire on strict mode's
  // test remount, in the very commit that starts the opening as the queue empties.
  useEffect(() => {
    if (kind && !stillToday) useDecorMoments.getState().setOpening(null);
  }, [kind, stillToday]);

  if (!kind || !stillToday) return null;
  return <Run key={kind} kind={kind} />;
}

function Run({ kind }: { kind: "oct29" | "apr23" }) {
  const [phase, setPhase] = useState<Phase>("wait");
  const [fade, setFade] = useState<number | null>(null);
  const step = useRef<{ typed?: () => void; signed?: () => void }>({});
  const [fontReady, setFontReady] = useState(false);
  const measure = useMemo(() => (fontReady ? canvasMeasure(SIZE) : null), [fontReady]);

  useEffect(() => {
    let alive = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const wait = (ms: number) => new Promise<void>(res => {
      const t = setTimeout(() => {
        timers.delete(t);
        res();
      }, ms);
      timers.add(t);
    });
    const until = (key: "typed" | "signed") => new Promise<void>(res => {
      step.current[key] = res;
    });
    const patch = useDecorMoments.getState().patchOpening;

    const end = () => {
      alive = false;
      timers.forEach(clearTimeout);
      timers.clear();
    };
    const quick = () => {
      if (!alive) return;
      end();
      setFade(QUICK_FADE_MS);
      patch({ heroHidden: false, quietHidden: false, quick: true });
      const t = setTimeout(() => useDecorMoments.getState().setOpening(null), QUICK_MS);
      timers.add(t);
    };

    (async () => {
      await wait(500);
      if (!alive) return;
      patch({ heroHidden: true });
      await Promise.all([wait(HERO_OUT_MS), loadOpeningFont()]);
      if (!alive) return;
      setFontReady(true);
      const typed = until("typed");
      setPhase("type");
      await typed;
      if (!alive) return;
      if (kind === "oct29") {
        await wait(700);
        if (!alive) return;
        const signed = until("signed");
        setPhase("sign");
        await signed;
        if (!alive) return;
      }
      setPhase("hold");
      await wait(2600);
      if (!alive) return;
      setFade(FADE_OUT_MS);
      await wait(FADE_OUT_MS);
      if (!alive) return;
      patch({ heroHidden: false });
      await wait(HERO_BACK_MS + 300);
      if (!alive) return;
      patch({ quietHidden: false });
      await wait(QUIET_BACK_MS);
      if (!alive) return;
      alive = false;
      useDecorMoments.getState().setOpening(null);
    })();

    window.addEventListener("pointerdown", quick, true);
    window.addEventListener("keydown", quick, true);
    return () => {
      end();
      timers.forEach(clearTimeout);
      window.removeEventListener("pointerdown", quick, true);
      window.removeEventListener("keydown", quick, true);
    };
  }, [kind]);

  const tw = measure ? Math.max(...SOZ_LINES.map(l => measure(l))) : 0;
  const withSig = kind === "oct29";
  // The group's box around the words' centre: the signature sits under them, a little to the right.
  const left = withSig ? Math.min(-tw / 2, -SIG_OFF) : -tw / 2;
  const right = withSig ? Math.max(tw / 2, SIG_W - SIG_OFF) : tw / 2;
  const textH = (SOZ_LINES.length - 1) * GAP + SIZE;
  const height = textH + (withSig ? SIG_GAP + signatureHeight(SIG_W) : 0);

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 flex items-center justify-center z-[7]"
      style={{ pointerEvents: "none", opacity: fade === null ? 1 : 0, transition: fade === null ? "none" : `opacity ${fade}ms ease-in-out` }}
    >
      {phase !== "wait" && measure && (
        <div className="relative" style={{ width: right - left, height }}>
          <div className="absolute" style={{ left: -tw / 2 - left, top: 0 }}>
            <Typewriter lines={SOZ_LINES} size={SIZE} lineGap={GAP} measure={measure} onDone={() => step.current.typed?.()} />
          </div>
          {withSig && (phase === "sign" || phase === "hold") && (
            <div data-signature className="absolute" style={{ left: -SIG_OFF - left, top: textH + SIG_GAP }}>
              <SignaturePen width={SIG_W} onDone={() => step.current.signed?.()} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
