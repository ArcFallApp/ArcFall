import { createJSONStorage, type PersistStorage, type StateStorage } from "zustand/middleware";

// Cards and removed ids live in the webview's sessionStorage: they survive a reload and
// are gone when the app closes. Keys carry a version so an old shape is never read as new.
export const CARDS_KEY = "arcfall.cards.v1";
export const IGNORED_KEY = "arcfall.ignoredIds.v1";

// sessionStorage can be missing (tests without a window) or full: saving then silently stops
// and the screen keeps working from memory.
export const safeSessionStorage: StateStorage = {
  getItem: name => {
    try {
      return window.sessionStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      window.sessionStorage.setItem(name, value);
    } catch {
      // Full or unavailable: keep going without saving.
    }
  },
  removeItem: name => {
    try {
      window.sessionStorage.removeItem(name);
    } catch {
      // Unavailable: nothing to remove.
    }
  }
};

// The cards' storage: a set that leaves the cards as they were (a log line, a notice) writes
// nothing, so a busy download does not rewrite every card on each line.
export function createCardsStorage<S extends { items: unknown }>(
  storage: StateStorage = safeSessionStorage
): PersistStorage<S> {
  const json = createJSONStorage<S>(() => storage)!;
  let lastItems: unknown;
  return {
    getItem: name => json.getItem(name),
    setItem: (name, value) => {
      if (value.state.items === lastItems) return;
      lastItems = value.state.items;
      return json.setItem(name, value);
    },
    removeItem: name => json.removeItem(name)
  };
}

function readIds(storage: StateStorage): string[] {
  try {
    const raw = storage.getItem(IGNORED_KEY);
    if (typeof raw !== "string") return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(v => typeof v === "string") ? parsed : [];
  } catch {
    return [];
  }
}

// The ids of removed cards: a late event for one of them never brings the card back,
// also after a reload. Each add writes the whole list back.
export function createIgnoredIds(storage: StateStorage = safeSessionStorage): Set<string> {
  const ids = new Set<string>(readIds(storage));
  const add = ids.add.bind(ids);
  ids.add = (id: string) => {
    add(id);
    try {
      void storage.setItem(IGNORED_KEY, JSON.stringify([...ids]));
    } catch {
      // Full or unavailable: the id is still known for this page.
    }
    return ids;
  };
  return ids;
}
