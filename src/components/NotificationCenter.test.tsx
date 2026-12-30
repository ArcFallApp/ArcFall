// @vitest-environment jsdom
// Both toast stacks must sit above the settings window (z-[9999]): a settings error pushed while
// it is open would otherwise be drawn under it and never seen.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NotificationCenter } from "./NotificationCenter";

afterEach(cleanup);

const zIndexOf = (el: HTMLElement): number | null => {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const match = /(?:^|\s)z-(?:\[(\d+)\]|(\d+))(?:\s|$)/.exec(node.className);
    if (match && node.className.includes("fixed")) return Number(match[1] ?? match[2]);
  }
  return null;
};

describe("NotificationCenter layers", () => {
  it("draws top and bottom toasts above the settings window", () => {
    render(
      <NotificationCenter
        toasts={[
          { id: "a", message: "top message", type: "error", placement: "top" },
          { id: "b", message: "bottom message", type: "error" }
        ]}
        onDismiss={() => {}}
      />
    );
    expect(zIndexOf(screen.getByText("top message"))).toBeGreaterThan(9999);
    expect(zIndexOf(screen.getByText("bottom message"))).toBeGreaterThan(9999);
  });
});
