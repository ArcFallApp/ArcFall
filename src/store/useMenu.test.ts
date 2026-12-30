import { beforeEach, describe, expect, it, vi } from "vitest";

const setAutoStart = vi.fn();
vi.mock("../lib/ipc", () => ({ ipc: { setAutoStart: (p: { value: boolean }) => setAutoStart(p) } }));
let whatsNewUnseen = false;
vi.mock("../features/whatsNew/useWhatsNewStore", () => ({
  useWhatsNewStore: { getState: () => ({ hasUnseen: () => whatsNewUnseen }) }
}));

const { useMenuStore } = await import("./useMenu");
const { useWhenDoneStore } = await import("../features/whenDone/useWhenDoneStore");

const toggle = () => useMenuStore.getState().toggleAutoStart();

describe("start with Windows toggle", () => {
  beforeEach(() => {
    setAutoStart.mockReset();
    useMenuStore.getState().loadAutoStart(false);
  });

  it("lives only in Settings now, not in the File menu", () => {
    const file = useMenuStore.getState().getMenusWithPermissions().find(m => m.key === "file")!;
    expect(file.items.map(i => i.id)).not.toContain("start-with-windows");
  });

  it("toggling asks the backend and keeps the value it reads back from the registry", async () => {
    setAutoStart.mockResolvedValue(false); // the registry write did not take
    await toggle();
    expect(setAutoStart).toHaveBeenCalledWith({ value: true });
    expect(useMenuStore.getState().autoStart).toBe(false);

    setAutoStart.mockResolvedValue(true);
    await toggle();
    expect(useMenuStore.getState().autoStart).toBe(true);
  });

  it("a failing backend leaves the state unchanged", async () => {
    setAutoStart.mockRejectedValue(new Error("denied"));
    await toggle();
    expect(useMenuStore.getState().autoStart).toBe(false);
  });
});

describe("Help menu", () => {
  const whatsNewItem = () =>
    useMenuStore
      .getState()
      .getMenusWithPermissions()
      .find(m => m.key === "help")!
      .items.find(i => i.id === "whats-new")!;

  it("marks What's new with a New badge until the current notes are seen", () => {
    whatsNewUnseen = true;
    expect(whatsNewItem().badgeKey).toBe("menu.badge.new");
    whatsNewUnseen = false;
    expect(whatsNewItem().badgeKey).toBeUndefined();
  });

  it("offers About, and the project page stays greyed out until the repository exists", () => {
    const help = useMenuStore.getState().getMenusWithPermissions().find(m => m.key === "help")!;
    expect(help.items.find(i => i.id === "about")?.disabled).toBeFalsy();
    expect(help.items.find(i => i.id === "project-page")?.disabled).toBe(true);
  });

  it("offers Check for updates right after What's new", () => {
    const help = useMenuStore.getState().getMenusWithPermissions().find(m => m.key === "help")!;
    const ids = help.items.map(i => i.id);
    expect(ids.indexOf("check-updates")).toBe(ids.indexOf("whats-new") + 1);
    expect(help.items.find(i => i.id === "check-updates")?.disabled).toBeFalsy();
  });
});

describe("Downloads menu", () => {
  it("no longer carries the When done rows: the timer moved to the top bar", () => {
    const downloads = useMenuStore.getState().getMenusWithPermissions().find(m => m.key === "downloads")!;
    expect(downloads.items.filter(i => i.id.startsWith("when-done") || i.id === "divider-when-done")).toEqual([]);
  });
});
