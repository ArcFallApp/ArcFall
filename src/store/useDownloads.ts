import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DownloadItem } from "../types";
import { CARDS_KEY, createCardsStorage } from "../lib/sessionStore";

interface Notification {
  id: string;
  message: string;
  type: "success" | "error" | "warning";
  count?: number;
  createdAt: number;
  durationMs?: number;
  placement?: "top" | "bottom";
}

interface DownloadState {
  items: DownloadItem[];
  logs: Record<string, string[]>;

  notifications: Notification[];
  notificationQueue: Notification[];

  upsertItem: (item: Partial<DownloadItem> & { id: string }) => void;
  removeItem: (id: string) => void;
  appendLog: (id: string, line: string) => void;
  seedLogs: (id: string, lines: string[]) => void;

  pushNotification: (
    notification: Omit<Notification, "id" | "createdAt" | "count"> &
      Partial<Pick<Notification, "id">>
  ) => void;
  dismissNotification: (id: string) => void;
}

const MAX_VISIBLE_NOTIFICATIONS = 3;

// Cards (only items, in order) are kept in sessionStorage: a reload brings them back, closing
// the app forgets them. Logs and notifications are never saved.
export const useDownloads = create<DownloadState>()(persist(set => ({
  items: [],
  logs: {},

  notifications: [],
  notificationQueue: [],

  upsertItem: item =>
    set(state => {
      const existing = state.items.find(i => i.id === item.id);
      if (existing) {
        return {
          items: state.items.map(i =>
            i.id === item.id ? { ...i, ...item } : i
          )
        };
      }

      const getYouTubeId = (url: string) => {
        try {
          const u = new URL(url);
          if (u.hostname.includes("youtube.com")) return u.searchParams.get("v");
          if (u.hostname.includes("youtu.be")) return u.pathname.slice(1);
          return null;
        } catch {
          return null;
        }
      };

      const videoId = getYouTubeId(item.url || "");

      // Every field the first upsert gives is kept (parts, format choice, trial mark...);
      // the lines below only fill defaults.
      const next: DownloadItem = {
        ...item,
        id: item.id,
        url: item.url || "",
        status: (item as DownloadItem).status || "pending",
        // A card is created with the format and quality of the profile it started with.
        format: item.format || "mp4",
        quality: item.quality || "",
        title: item.title || "Untitled",
        outputDir: item.outputDir,
        // A retry of a card that never started reuses this profile (useDownloadActions.handleRestart).
        profileId: item.profileId,
        // The browser this run sent cookies from: the error message names it.
        cookiesBrowser: item.cookiesBrowser,
        cookieRetry: item.cookieRetry,
        percent: item.percent || 0,
        paused: item.paused ?? false,
        thumb: videoId
          ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
          : item.thumb ?? undefined
      };

      return { items: [...state.items, next] };
    }),

  removeItem: id =>
    set(state => ({
      items: state.items.filter(i => i.id !== id),
      logs: Object.fromEntries(Object.entries(state.logs).filter(([key]) => key !== id))
    })),

  appendLog: (id, line) =>
    set(state => {
      const existing = state.logs[id] ?? [];
      const next = [...existing, line].slice(-400);
      return { logs: { ...state.logs, [id]: next } };
    }),

  // A restored card's log comes from Rust; lines that arrived live meanwhile are newer and stay.
  seedLogs: (id, lines) =>
    set(state => (state.logs[id] ? state : { logs: { ...state.logs, [id]: lines.slice(-400) } })),

  pushNotification: notification =>
    set(state => {
      const { notifications, notificationQueue } = state;

      const usedIds = new Set([
        ...notifications.map(n => n.id),
        ...notificationQueue.map(n => n.id)
      ]);

      const groupMatch = (n: Notification) =>
        n.message === notification.message &&
        n.type === notification.type &&
        (n.placement ?? "bottom") === (notification.placement ?? "bottom") &&
        (n.durationMs ?? 0) === (notification.durationMs ?? 0);

      const existingVisible = notifications.find(groupMatch);
      if (existingVisible) {
        return {
          notifications: notifications.map(n =>
            n.id === existingVisible.id
              ? {
                ...n,
                count: (n.count ?? 1) + 1,
                createdAt: Date.now()
              }
              : n
          ),
          notificationQueue
        };
      }

      const existingQueued = notificationQueue.find(groupMatch);
      if (existingQueued) {
        return {
          notifications,
          notificationQueue: notificationQueue.map(n =>
            n.id === existingQueued.id
              ? {
                ...n,
                count: (n.count ?? 1) + 1,
                createdAt: Date.now()
              }
              : n
          )
        };
      }

      let newId = notification.id ?? crypto.randomUUID();
      while (usedIds.has(newId)) {
        newId = crypto.randomUUID();
      }

      const newNotification: Notification = {
        id: newId,
        message: notification.message,
        type: notification.type,
        count: 1,
        createdAt: Date.now(),
        durationMs:
          typeof notification.durationMs === "number" && notification.durationMs > 0
            ? notification.durationMs
            : undefined,
        placement: notification.placement === "top" ? "top" : "bottom"
      };

      if (newNotification.placement === "top") {
        return {
          notifications: [...notifications, newNotification],
          notificationQueue
        };
      }

      if (notifications.length < MAX_VISIBLE_NOTIFICATIONS) {
        return {
          notifications: [...notifications, newNotification],
          notificationQueue
        };
      }

      return {
        notifications,
        notificationQueue: [...notificationQueue, newNotification]
      };
    }),

  dismissNotification: id =>
    set(state => {
      const { notifications, notificationQueue } = state;

      const remainingVisible = notifications.filter(n => n.id !== id);
      const removedFromVisible =
        remainingVisible.length !== notifications.length;

      if (removedFromVisible && notificationQueue.length > 0) {
        const [next, ...rest] = notificationQueue;
        return {
          notifications: [...remainingVisible, next],
          notificationQueue: rest
        };
      }

      return {
        notifications: remainingVisible,
        notificationQueue: notificationQueue.filter(n => n.id !== id)
      };
    })
}), {
  name: CARDS_KEY,
  version: 1,
  storage: createCardsStorage<{ items: DownloadItem[] }>(),
  partialize: state => ({ items: state.items })
}));

if (typeof window !== "undefined" && import.meta.env.MODE === "development") {
  (window as any).downloadsStore = {
    getState: useDownloads.getState,
    setState: useDownloads.setState,
    push: (message: string, type: "success" | "error" | "warning" = "error") => {
      useDownloads.getState().pushNotification({ message, type });
    },
    dismiss: (id: string) => {
      useDownloads.getState().dismissNotification(id);
    }
  };
}
