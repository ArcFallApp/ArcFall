// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ipc } from "./index";

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  delete (window as any).arcfallAPI;
  logged.mockRestore();
});

describe("app update IPC errors", () => {
  it("does not log a cancelled install", async () => {
    (window as any).arcfallAPI = { appUpdateInstall: () => Promise.reject("cancelled") };
    await expect(ipc.appUpdateInstall()).rejects.toBe("cancelled");
    expect(logged).not.toHaveBeenCalled();
  });

  it("does not log an offline check", async () => {
    (window as any).arcfallAPI = { appUpdateCheck: () => Promise.reject("network") };
    await expect(ipc.appUpdateCheck({})).rejects.toBe("network");
    expect(logged).not.toHaveBeenCalled();
  });

  it("still logs a real install failure", async () => {
    (window as any).arcfallAPI = { appUpdateInstall: () => Promise.reject("badChecksum") };
    await expect(ipc.appUpdateInstall()).rejects.toBe("badChecksum");
    expect(logged).toHaveBeenCalled();
  });
});
