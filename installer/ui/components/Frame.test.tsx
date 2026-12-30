// The hero's letters line up with the window's middle, not the picture's.
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Frame } from "./Frame";

afterEach(cleanup);

it("steps the Türük picture 33 px right: its letters stand 5.7 % of the drawn 576 px left of its middle", () => {
  const { container } = render(
    <Frame lang="tr" onLang={() => {}} hero="full">
      <div />
    </Frame>,
  );
  const img = container.querySelector("img") as HTMLImageElement;
  const classes = img.className.split(/\s+/);
  expect(classes).toContain("translate-x-[33px]");
  expect(classes).toContain("scale-[.8]");
});
