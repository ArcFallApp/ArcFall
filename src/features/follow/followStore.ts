// The follow state Rust keeps (follow.json), mirrored for the wifi page, the channel page and the
// dot on the wifi button. Rust says `follow:changed` after every change; the store reloads then.
import { create } from "zustand";
import { ipc } from "../../lib/ipc";
import type { FollowChannel, FollowState } from "./types";

const hasSomethingNew = (c: FollowChannel) => c.unseenBadge > 0 || c.videos.some(v => v.state === "pendingDecision");

/** Channels with something new first; otherwise the order they were added in. */
export function sortChannels(channels: FollowChannel[]): FollowChannel[] {
  return [...channels.filter(hasSomethingNew), ...channels.filter(c => !hasSomethingNew(c))];
}

/** Something for the user to look at: a channel's "N new" or videos waiting for Download / Skip. */
export function hasNews(state: FollowState | null): boolean {
  return (state?.channels ?? []).some(hasSomethingNew);
}

type FollowStore = {
  /** null until the first load. */
  state: FollowState | null;
  hasNews: boolean;
  refresh: () => Promise<void>;
  /** The add window's link; null = the window is closed, "" = open and empty. */
  addUrl: string | null;
  /** Opens the add window (the wifi page, the address-bar pill, a card menu). */
  openAdd: (url?: string) => void;
  closeAdd: () => void;
  /** The channel page shown on the wifi page; null = the card grid. */
  openKey: string | null;
  setOpenKey: (key: string | null) => void;
};

export const useFollow = create<FollowStore>(set => ({
  state: null,
  hasNews: false,
  addUrl: null,
  openAdd: (url = "") => set({ addUrl: url }),
  closeAdd: () => set({ addUrl: null }),
  openKey: null,
  setOpenKey: key => set({ openKey: key }),
  refresh: async () => {
    try {
      const state = await ipc.follow.state();
      set({ state, hasNews: hasNews(state) });
    } catch {
      // The last state stays; the next change tries again.
    }
  }
}));

// "Which followed channel is this link?" — Rust matches the address, or a YouTube link's channel
// id or handle. Asked once per link; any change to the follow state asks again.
const followedCache = new Map<string, Promise<string | null>>();
useFollow.subscribe((now, before) => {
  if (now.state !== before.state) followedCache.clear();
});

export function followedKeyCached(url: string): Promise<string | null> {
  let answer = followedCache.get(url);
  if (!answer) {
    answer = ipc.follow.followedKey({ url }).catch(() => null);
    followedCache.set(url, answer);
  }
  return answer;
}

/** Loads once and on every `follow:changed`; returns the unsubscribe. */
export function startFollowSync(): () => void {
  const refresh = () => void useFollow.getState().refresh();
  const stop = ipc.follow.onChanged(refresh);
  refresh();
  return stop;
}
