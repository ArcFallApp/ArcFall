// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FooterStatus } from "./FooterStatus";

afterEach(cleanup);

const footer = (whenDone: { action: "sleep" | "shutdown"; title: string } | null) =>
  render(
    <FooterStatus
      itemsCount={0}
      avgProgress={0}
      hasError={false}
      hasPaused={false}
      summary={{ kind: "checking" } as any}
      tools={[]}
      onOpenDependencies={() => {}}
      profileSelector={null}
      whenDone={whenDone}
    />
  );

describe("FooterStatus timer mark", () => {
  it("carries the timer's own tooltip", () => {
    footer({ action: "sleep", title: "21:32'de bilgisayar uyuyacak" });
    expect(screen.getByRole("img").getAttribute("title")).toBe("21:32'de bilgisayar uyuyacak");
  });

  it("is absent while the timer is off", () => {
    footer(null);
    expect(screen.queryByRole("img")).toBeNull();
  });
});
