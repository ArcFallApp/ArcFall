// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WhatsNewModal } from "./WhatsNewModal";
import { useWhatsNewStore } from "../../features/whatsNew/useWhatsNewStore";
import { useMenuStore } from "../../store/useMenu";

describe("What's new window", () => {
  afterEach(() => {
    cleanup();
    useWhatsNewStore.setState({ open: false });
  });

  it("links to all releases on GitHub at the bottom left, beside the close button", () => {
    useMenuStore.setState({ language: "turkish" });
    useWhatsNewStore.setState({ appVersion: "1.0.0" });
    useWhatsNewStore.getState().openAll();
    render(<WhatsNewModal />);
    const link = screen.getByRole("link", { name: "Tüm sürümler GitHub'da →" });
    expect(link.getAttribute("href")).toBe("https://github.com/ArcFallApp/ArcFall/releases");
    expect(link.getAttribute("target")).toBe("_blank");
    const footer = link.parentElement!;
    expect(footer.firstElementChild).toBe(link);
    expect(footer.lastElementChild?.textContent).toBe("Harika, başlayalım");
  });
});
