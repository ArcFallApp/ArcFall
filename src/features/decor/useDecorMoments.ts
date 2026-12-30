import { create } from "zustand";
import type { OpeningKind } from "./openingRule";

/** The day's one-off moments, shared by the pieces that step aside for them (Türük, the buttons
 * under it, the greeting line, the beam). */
export interface OpeningState {
  kind: OpeningKind;
  /** Türük faded out while the words are written. */
  heroHidden: boolean;
  /** The sponsor button, the version and "Open Change Log" are hidden. */
  quietHidden: boolean;
  /** Ended early by a click or a key: everything comes back in 600 ms. */
  quick: boolean;
}

interface DecorMoments {
  opening: OpeningState | null;
  /** This launch's opening has been decided (played or not). Until then, on a day with an opening,
   * the beam, the greeting and the buttons under Türük wait: they would otherwise show at launch
   * and be taken away a moment later (the trigger runs after the hero's own effects). */
  openingDecided: boolean;
  /** Türük was off screen when the launch decided (a full queue, another view): today's opening
   * plays the moment Türük shows. Until then the beam and the buttons under Türük wait. */
  openingAwaitsHero: boolean;
  standstill: boolean;
  /** New Year's Eve: the second being counted (10…1) in the greeting line, or null. */
  countdown: number | null;
  /** New Year's Eve: midnight came while this run counted down to it (Türük's burst and beam). */
  newYear: { at: number; dayKey: string } | null;
  /** Goes up each time a download is recorded in the year's count (the bubble's summary re-reads). */
  yearStatsRev: number;
  setOpening: (o: OpeningState | null) => void;
  patchOpening: (p: Partial<OpeningState>) => void;
  setStandstill: (on: boolean) => void;
  setCountdown: (n: number | null) => void;
  fireNewYear: (at: number, dayKey: string) => void;
  yearStatsChanged: () => void;
}

export const useDecorMoments = create<DecorMoments>(set => ({
  opening: null,
  openingDecided: false,
  openingAwaitsHero: false,
  standstill: false,
  countdown: null,
  newYear: null,
  yearStatsRev: 0,
  setOpening: opening => set({ opening }),
  patchOpening: p => set(s => (s.opening ? { opening: { ...s.opening, ...p } } : s)),
  setStandstill: standstill => set({ standstill }),
  setCountdown: countdown => set(s => (s.countdown === countdown ? s : { countdown })),
  fireNewYear: (at, dayKey) => set({ newYear: { at, dayKey } }),
  yearStatsChanged: () => set(s => ({ yearStatsRev: s.yearStatsRev + 1 }))
}));

/** True while today has an opening and this launch has not decided about it yet. */
export function useOpeningPending(dayHasOpening: boolean): boolean {
  const decided = useDecorMoments(s => s.openingDecided);
  return dayHasOpening && !decided;
}

/** Türük's own pieces (the beam, the buttons under it) also wait while the opening waits for Türük. */
export function useHeroOpeningPending(dayHasOpening: boolean): boolean {
  const decided = useDecorMoments(s => s.openingDecided);
  const awaits = useDecorMoments(s => s.openingAwaitsHero);
  return dayHasOpening && (!decided || awaits);
}
