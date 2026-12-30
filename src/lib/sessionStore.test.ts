// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import { createIgnoredIds, IGNORED_KEY } from "./sessionStore";

describe("createIgnoredIds", () => {
  beforeEach(() => sessionStorage.clear());

  it("a removed id is still known after a reload", () => {
    const a = createIgnoredIds();
    a.add("x");
    expect(createIgnoredIds().has("x")).toBe(true);
  });

  it("corrupt stored ids start an empty set", () => {
    sessionStorage.setItem(IGNORED_KEY, "{oops");
    expect(createIgnoredIds().size).toBe(0);
  });

  it("stored data that is not a list of strings starts an empty set", () => {
    sessionStorage.setItem(IGNORED_KEY, JSON.stringify({ a: 1 }));
    expect(createIgnoredIds().size).toBe(0);
  });

  it("a storage that throws on save still remembers the id for this page", () => {
    const throwing: StateStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {}
    };
    const ids = createIgnoredIds(throwing);
    expect(() => ids.add("y")).not.toThrow();
    expect(ids.has("y")).toBe(true);
  });
});
