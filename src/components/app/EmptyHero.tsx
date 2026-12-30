import { useEffect, useId, useRef, useState } from "react";
import { motion } from "framer-motion";
import { useDayDecor } from "../../features/decor/useDayDecor";
import { useDecorMoments, useHeroOpeningPending } from "../../features/decor/useDecorMoments";
import { HERO_BACK_MS, HERO_OUT_MS, QUICK_MS, QUIET_BACK_MS } from "../decor/opening/OpeningStage";
import { TurukBeam } from "../decor/TurukBeam";
import { NewYearBurst } from "../decor/NewYearBurst";
import { takeAutoBeam, takeHoverBeam } from "../decor/beamGate";
import { TurukBubble } from "../decor/TurukBubble";
import { formatDecorText } from "../decor/decorText";
import { useYearSummary } from "../../features/decor/useYearSummary";
import { formatYearSummary } from "../../features/decor/yearSummary";
import { useI18n } from "../../hooks/useI18n";
import { useWhatsNewStore } from "../../features/whatsNew/useWhatsNewStore";
import { Lightbulb } from "lucide-react";
import { PROJECT_LINKS } from "../../config/projectLinks";
import { Credit } from "./Credit";
// Start-screen artwork (Blender render: "Türük" in Old Turkic, red hewn stone).
import heroTuruk from "../../../assets/brand/hero-turuk.webp";
// Winter: the same stone with a thin snow cap (Blender, assets/decor/KAYNAK.txt), 18 px taller above.
import turukSnowThin from "../../../assets/decor/turuk-snow-thin.webp";
import { TURUK_SNOW_H, TURUK_SNOW_W, TurukSnow } from "../decor/winter/TurukSnow";

const STANDSTILL_FILTER = "grayscale(1) brightness(1.7) contrast(1.15)";
/** The letters stand 5.7 % of the picture's width left of its middle (both pictures, measured on the
 * red of the stone): the box steps right by as much so they line up with the button under them. */
const INK_SHIFT = Math.round(330 * 0.057);
/** The way back from the minute's filter to the day's: 1 s delay + 5 s ease. */
const RETURN_MS = 6000;

interface Props {
  version: string;
}

export function EmptyHero({ version }: Props) {
  const { t, lang } = useI18n();
  const decor = useDayDecor();
  const [hover, setHover] = useState(false);
  const bubble = decor?.bubble;
  // New Year's days: the year's count under the day, read again each time the bubble opens.
  const summaryYear = decor?.summaryYear ?? null;
  const yearTotal = useYearSummary(summaryYear, hover);
  const summary = summaryYear != null && yearTotal ? formatYearSummary(t, lang, summaryYear, yearTotal) : null;
  const bubbleId = useId();
  // The same date the decor was computed for: a second clock could disagree at midnight.
  const dayKey = decor?.dateKey ?? "";
  const beamMs = decor?.beamMs ?? null;
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const snowy = !!decor?.turukSnow;
  const [beamRun, setBeamRun] = useState(0);
  // The 29 October / 23 April opening: Türük fades while the words are written, the buttons under
  // it wait hidden, and the day's beam waits for the opening to end.
  const opening = useDecorMoments(s => s.opening);
  const pending = useHeroOpeningPending(!!decor?.opening);
  const openingOn = !!opening || pending;
  const heroHidden = !!opening?.heroHidden;
  const quietHidden = !!opening?.quietHidden || pending;
  const quick = !!opening?.quick;
  // 10 November 09.05: Türük darkens and the buttons give way to the minute's words (Standstill).
  const standstill = useDecorMoments(s => s.standstill);
  const quietGone = quietHidden || standstill;
  // Back from the minute the day's grey and the buttons ease in; at any other time (the settings arriving at
  // launch, the queue emptying) it shows at once, so Türük never starts red on 10 November.
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (standstill) {
      setReturning(true);
      return;
    }
    const t = setTimeout(() => setReturning(false), RETURN_MS);
    return () => clearTimeout(t);
  }, [standstill]);
  const quietTransition = quietHidden
    ? "none"
    : standstill
      ? "opacity 2s ease"
      : opening
        ? `opacity ${quick ? QUICK_MS : QUIET_BACK_MS}ms ease-in-out`
        : returning
          ? "opacity 2s ease 4.5s"
          : `opacity ${QUIET_BACK_MS}ms ease-in-out`;
  // The beam crosses by itself once a day, the first time Türük shows on a special day. A window in
  // the tray or minimised does not count: the pass waits until it comes back. WebView2 keeps
  // visibilityState "visible" there (checked live), so focus is what tells.
  useEffect(() => {
    if (!beamMs || openingOn) return;
    const tryAuto = () => {
      if (document.visibilityState === "hidden" || !document.hasFocus()) return false;
      if (takeAutoBeam(dayKey, performance.now())) setBeamRun(r => r + 1);
      return true;
    };
    if (tryAuto()) return;
    const onShow = () => {
      if (tryAuto()) stop();
    };
    const stop = () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return stop;
  }, [beamMs, dayKey, openingOn]);
  // New Year's midnight while Türük shows: the gold burst, and one beam taken as the new day's pass
  // (so the gap rule and 1 January's own pass count it). A midnight from before Türük showed (a full
  // queue at 00.00) brings neither: 1 January's own pass then comes as on any special day.
  const newYear = useDecorMoments(s => s.newYear);
  const newYearAtMount = useRef(newYear);
  const [burstRun, setBurstRun] = useState(0);
  useEffect(() => {
    if (!newYear || newYear === newYearAtMount.current) return;
    // In the tray or minimised (focus is what tells, as above) nobody sees it: no burst, and the
    // beam's slot stays for 1 January's own pass when the window comes back.
    if (document.visibilityState === "hidden" || !document.hasFocus()) return;
    setBurstRun(r => r + 1);
    if (beamMs && takeAutoBeam(newYear.dayKey, performance.now())) setBeamRun(r => r + 1);
  }, [newYear]); // only a new midnight fires, not a setting change
  // Hidden for the opening, Türük takes no pointer: no unseen bubble, no hover beam spent.
  useEffect(() => {
    if (heroHidden) setHover(false);
  }, [heroHidden]);
  const onEnter = () => {
    if (heroHidden) return;
    setHover(true);
    if (beamMs && takeHoverBeam(performance.now())) setBeamRun(r => r + 1);
  };
  return (
    <motion.div
      className="flex flex-col items-center justify-center py-10 text-center space-y-4"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {/* <div className="bg-[var(--bg-deep)] border border-[var(--line-soft)] rounded-2xl p-6 shadow-[0_18px_36px_rgba(0,0,0,0.45)]"> */}
      {/* Türük and what the calendar puts on it: the day's bubble on hover, grey on 10 November. */}
      <div
        ref={setBox}
        data-turuk
        className="relative"
        style={{
          // The snow cap sits above the stone: pull the box up so nothing below moves.
          ...(snowy ? { marginTop: -18 } : {}),
          // `left`, not a transform: a transform would carry the burst's fixed sparks off the page.
          left: INK_SHIFT,
          opacity: heroHidden ? 0 : 1,
          pointerEvents: heroHidden ? "none" : undefined,
          transition: `opacity ${heroHidden ? HERO_OUT_MS : quick ? QUICK_MS : HERO_BACK_MS}ms cubic-bezier(.45,0,.55,1)`
        }}
        onMouseEnter={onEnter}
        onMouseLeave={() => setHover(false)}
      >
        <img
          ref={setImg}
          src={snowy ? turukSnowThin : heroTuruk}
          alt="Türük"
          aria-describedby={bubble ? bubbleId : undefined}
          width={snowy ? TURUK_SNOW_W : 330}
          height={snowy ? TURUK_SNOW_H : 138}
          draggable={false}
          className="select-none block"
          style={
            standstill
              ? { filter: STANDSTILL_FILTER, transition: "filter 4s ease" }
              : decor?.heroFilter
                ? { filter: decor.heroFilter, ...(returning ? { transition: "filter 5s ease 1s" } : {}) }
                : undefined
          }
        />
        {snowy && <TurukSnow box={box} />}
        {beamMs && <TurukBeam img={img} durationMs={beamMs} run={beamRun} />}
        <NewYearBurst img={img} run={burstRun} />
        {bubble && (
          <TurukBubble id={bubbleId} name={formatDecorText(t, bubble.name)} sub={formatDecorText(t, bubble.sub)} open={hover} extra={summary ?? undefined} />
        )}
      </div>
      <div
        data-hero-quiet
        className="flex flex-col items-center space-y-4"
        // Hidden buttons leave the tab order and the accessibility tree too (React 18 knows no inert prop).
        {...(quietGone ? { inert: "", "aria-hidden": true } : {})}
        style={{
          opacity: quietGone ? 0 : 1,
          pointerEvents: quietGone ? "none" : undefined,
          transition: quietTransition
        }}
      >
        <a
          href={PROJECT_LINKS.newIssue}
          target="_blank"
          rel="noreferrer"
          className="px-4 py-2 rounded-md border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--bg-deep)] flex items-center gap-2"
        >
          <Lightbulb strokeWidth={2} size={20} />
          {t("emptyHero.button")}
        </a>
        <div className="text-[15px] font-semibold text-gray-300"> {t("emptyHero.version")} {version || "1.0.0"}</div>
        <button onClick={() => useWhatsNewStore.getState().openAll()} className="text-[10px] font-light text-gray-400 hover:text-gray-200">
          {t("emptyHero.changeLog")}
        </button>
        <Credit
          className="text-[11px] font-light text-gray-500"
          linkClassName="text-gray-400 underline underline-offset-2 hover:text-gray-200"
        />
      </div>
    </motion.div>
  );
}
