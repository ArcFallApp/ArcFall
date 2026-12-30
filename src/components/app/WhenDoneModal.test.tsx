// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useI18n", () => ({
  useI18n: () => ({
    t: (key: string) =>
      (({
        "modal.whenDone.title.shutdown": "Bilgisayar kapanıyor",
        "modal.whenDone.title.sleep": "Bilgisayar uykuya geçiyor",
        "modal.whenDone.remaining": "{seconds} sn sonra",
        "modal.whenDone.now": "Şimdi yap",
        "modal.whenDone.cancel": "İptal",
        "modal.whenDone.doing.shutdown": "Kapatılıyor…"
      }) as Record<string, string>)[key] ?? key
  })
}));

const { WhenDoneModal } = await import("./WhenDoneModal");

afterEach(cleanup);

describe("WhenDoneModal", () => {
  it("shows what happens and how long is left", () => {
    render(<WhenDoneModal action="shutdown" remaining={42} onNow={() => {}} onCancel={() => {}} />);
    expect(screen.getByText("Bilgisayar kapanıyor")).toBeTruthy();
    expect(screen.getByText("42 sn sonra")).toBeTruthy();
  });

  it("does it now or cancels", () => {
    const onNow = vi.fn();
    const onCancel = vi.fn();
    render(<WhenDoneModal action="sleep" remaining={5} onNow={onNow} onCancel={onCancel} />);
    fireEvent.click(screen.getByText("Şimdi yap"));
    fireEvent.click(screen.getByText("İptal"));
    expect(onNow).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("opens with focus on the window, not a button: a Space or Enter meant elsewhere does nothing", () => {
    render(<WhenDoneModal action="sleep" remaining={60} onNow={() => {}} onCancel={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole("alertdialog"));
  });

  it("is not drawn without a countdown", () => {
    const { container } = render(<WhenDoneModal action="sleep" remaining={null} onNow={() => {}} onCancel={() => {}} />);
    expect(container.innerHTML).toBe("");
  });

  it("once the action is under way it says so and the buttons do nothing", () => {
    const onNow = vi.fn();
    const onCancel = vi.fn();
    render(<WhenDoneModal action="shutdown" remaining={0} onNow={onNow} onCancel={onCancel} />);
    expect(screen.getByText("Kapatılıyor…")).toBeTruthy();
    expect(screen.queryByText("0 sn sonra")).toBeNull();
    fireEvent.click(screen.getByText("Şimdi yap"));
    fireEvent.click(screen.getByText("İptal"));
    expect(onNow).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Escape cancels, but not once the action is under way", () => {
    const onCancel = vi.fn();
    const { rerender } = render(<WhenDoneModal action="sleep" remaining={9} onNow={() => {}} onCancel={onCancel} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(<WhenDoneModal action="sleep" remaining={0} onNow={() => {}} onCancel={onCancel} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
