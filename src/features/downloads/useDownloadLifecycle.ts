import { useEffect } from "react";
import type { DownloadItem } from "../../types";
import type { AppState } from "../../state/appState";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

type UseDownloadLifecycleParams = {
  items: DownloadItem[];
  displayItems: DownloadItem[];
  viewMode: AppState["viewMode"];
  terminalSelectedId: AppState["terminalSelectedId"];
  setField: SetField;
  setDownloadStats: (active: number, paused: number, errorCount: number, total: number) => void;
};

export const useDownloadLifecycle = ({
  items,
  displayItems,
  viewMode,
  terminalSelectedId,
  setField,
  setDownloadStats
}: UseDownloadLifecycleParams) => {
  useEffect(() => {
    const activeStatuses = new Set(["pending", "started", "downloading", "processing", "metadata", "queued"]);
    const errorStatuses = new Set(["error"]);
    const active = items.filter(i => activeStatuses.has(i.status) && !i.paused).length;
    const paused = items.filter(i => i.status === "paused" || i.paused).length;
    const errorCount = items.filter(i => errorStatuses.has(i.status)).length;
    const total = items.length;
    setDownloadStats(active, paused, errorCount, total);
  }, [items, setDownloadStats]);

  useEffect(() => {
    if (viewMode !== "terminal") return;
    if (displayItems.length === 0) {
      setField("terminalSelectedId", null);
      return;
    }
    const exists = displayItems.some(it => it.id === terminalSelectedId);
    if (!exists) {
      setField("terminalSelectedId", displayItems[0].id);
    }
  }, [viewMode, displayItems, terminalSelectedId, setField]);
};
