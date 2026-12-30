// "Ask for format" and "Choose parts": the URL bar's two three-state buttons and the links waiting for the format window.
// "once" lives only here (it is off again after a relaunch); "always" is the app setting
// askFormatAlways, stored by Rust. One window at a time: links sent while it is open wait in
// `queue` (the head is the one shown).
import { create } from "zustand";
import { selectApp, useSettingsStore } from "../settings/useSettingsStore";
import type { SectionsChoice, VideoAnswer } from "../../lib/ipc/types";

export type AskMode = "off" | "once" | "always";

/** A link waiting for the window. `profileId`: the profile chosen when it was sent (Smart Mode
 * rule or the active one); `id`: the card id it will use; `restartId`: a failed card whose
 * "Pick a format" opened the window (the choice restarts it); `shownProfileId`: the profile the
 * user could see when it was sent (a different `profileId` is announced when it starts). */
export type AskRequest = {
  url: string;
  profileId: string;
  id?: string;
  restartId?: string;
  shownProfileId?: string;
  /** Which windows this link asks for (parts first, then format), read when it was sent. */
  steps: { parts: boolean; format: boolean };
  /** The parts step is behind it: `sections` is its answer, `answer` the video info it fetched. */
  partsDone?: boolean;
  sections?: SectionsChoice;
  answer?: VideoAnswer;
};

type AskFormatState = {
  once: boolean;
  /** "Choose parts" for the next download (its "always" is the app setting askPartsAlways). */
  partsOnce: boolean;
  queue: AskRequest[];
  /** A link of this run of "once" was downloaded: once turns off when the queue empties. */
  cardMade: boolean;
  toggleOnce(): void;
  toggleAlways(current: boolean): Promise<void>;
  /** The button: a click turns any mode off, or off → once; Shift+click is always ↔ off. */
  press(shift: boolean): void;
  /** The parts button, with the same rules as `press`. */
  pressParts(shift: boolean): void;
  /** The shown request's parts step is done: it stays first, with its answer, for the format step. */
  advance(patch: { sections?: SectionsChoice; answer?: VideoAnswer }): void;
  enqueue(r: AskRequest): void;
  /** The shown request is done (downloaded or cancelled); the next one, if any, is shown. */
  finishCurrent(madeCard: boolean): void;
  /** A card was made for a request already finished: once turns off now, or when the queue empties. */
  noteCardMade(): void;
};

const alwaysOn = () => selectApp(useSettingsStore.getState())?.askFormatAlways ?? false;
const partsAlwaysOn = () => selectApp(useSettingsStore.getState())?.askPartsAlways ?? false;

export const askModeOf = (always: boolean, once: boolean): AskMode => (always ? "always" : once ? "once" : "off");

/** The mode right now (read when a link is sent, not when it was rendered). */
export const currentAskMode = (): AskMode => askModeOf(alwaysOn(), useAskFormat.getState().once);
export const currentPartsMode = (): AskMode => askModeOf(partsAlwaysOn(), useAskFormat.getState().partsOnce);

export const useAskFormat = create<AskFormatState>((set, get) => ({
  once: false,
  partsOnce: false,
  queue: [],
  cardMade: false,
  toggleOnce: () => set(s => ({ once: !s.once, cardMade: false })),
  toggleAlways: async current => {
    await useSettingsStore.getState().updateApp({ askFormatAlways: !current });
  },
  press: shift => {
    const always = alwaysOn();
    if (shift) {
      set({ once: false, cardMade: false });
      void get().toggleAlways(always);
      return;
    }
    if (always) {
      void get().toggleAlways(true);
      return;
    }
    get().toggleOnce();
  },
  pressParts: shift => {
    const always = partsAlwaysOn();
    const setAlways = (v: boolean) => void useSettingsStore.getState().updateApp({ askPartsAlways: v });
    if (shift) {
      set({ partsOnce: false, cardMade: false });
      setAlways(!always);
      return;
    }
    if (always) {
      setAlways(false);
      return;
    }
    set(s => ({ partsOnce: !s.partsOnce, cardMade: false }));
  },
  advance: patch =>
    set(s => (s.queue.length ? { queue: [{ ...s.queue[0], ...patch, partsDone: true }, ...s.queue.slice(1)] } : {})),
  enqueue: r => set(s => ({ queue: [...s.queue, r] })),
  finishCurrent: madeCard =>
    set(s => {
      const queue = s.queue.slice(1);
      const cardMade = s.cardMade || madeCard;
      if (queue.length > 0) return { queue, cardMade };
      if (!cardMade) return { queue, cardMade: false };
      return { queue, cardMade: false, once: false, partsOnce: false };
    }),
  noteCardMade: () =>
    set(s => (s.queue.length > 0 ? { cardMade: true } : { cardMade: false, once: false, partsOnce: false }))
}));
