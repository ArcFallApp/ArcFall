// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useDecorMoments } from "../../features/decor/useDecorMoments";
import { GreetingLine } from "./GreetingLine";
import { formatDecorText } from "./decorText";
import { useSettingsStore } from "../../features/settings/useSettingsStore";
import { useMenuStore } from "../../store/useMenu";
import { translations } from "../../i18n/translations";

const setApp = (app: Record<string, unknown> | null) =>
  useSettingsStore.setState({ view: app ? ({ app, profiles: [] } as any) : null });
const tOf = (lang: "english" | "turkish") => (k: string) => translations[lang][k] ?? k;
const since = { key: "decor.sub.since", values: { date: [29, 10, 1923] as [number, number, number], n: 103 } };

describe("formatDecorText", () => {
  it("fills the date and the year count in Turkish", () => {
    expect(formatDecorText(tOf("turkish"), since)).toBe("29 Ekim 1923 · 103. yıl");
  });
  it("and in English", () => {
    expect(formatDecorText(tOf("english"), since)).toBe("29 October 1923 · year 103");
  });
});

describe("GreetingLine", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    useMenuStore.setState({ language: "turkish" });
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
  });

  it("greets 29 October with the star and crescent, and never takes a click", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    render(<GreetingLine />);
    const el = screen.getByText("29 Ekim Cumhuriyet Bayramımız Kutlu Olsun").closest("[data-greeting]") as HTMLElement;
    expect(el.querySelector('[data-icon="moonStar"]')).not.toBeNull();
    expect(el.className).toContain("pointer-events-none");
  });

  it("10 November is grey with the ribbon", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    render(<GreetingLine />);
    const el = screen.getByText("Gazi Mustafa Kemal Atatürk’ü saygı ve özlemle anıyoruz").closest("[data-greeting]") as HTMLElement;
    expect(el.querySelector('[data-icon="ribbon"]')).not.toBeNull();
    expect(el.style.color).toBe("rgb(163, 158, 151)");
  });

  it("keeps the Orhun words in Turkish on an English screen", () => {
    useMenuStore.setState({ language: "english" });
    vi.setSystemTime(new Date(2026, 11, 15, 12));
    render(<GreetingLine />);
    expect(screen.getByText(/“Türk milleti, titre ve kendine dön!” · Orhun Inscriptions/)).not.toBeNull();
  });

  it("says nothing on an ordinary day or with decorations off", () => {
    vi.setSystemTime(new Date(2026, 10, 12, 12));
    const a = render(<GreetingLine />);
    expect(a.container.querySelector("[data-greeting]")).toBeNull();
    a.unmount();
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: false, reduceMotion: false });
    const b = render(<GreetingLine />);
    expect(b.container.querySelector("[data-greeting]")).toBeNull();
  });
});

describe("decor texts", () => {
  it("every decor key exists in both languages", () => {
    const keys = (lang: "english" | "turkish") =>
      Object.keys(translations[lang]).filter(k => k.startsWith("decor.")).sort();
    expect(keys("english").length).toBeGreaterThan(0);
    expect(keys("english")).toEqual(keys("turkish"));
  });

  it("every key the calendar uses exists", async () => {
    const { dayDecor } = await import("../../features/decor/dayDecor");
    const days = [[10, 29], [4, 23], [5, 19], [8, 30], [3, 18], [11, 10], [9, 26], [12, 15], [3, 21], [5, 5], [12, 31], [6, 15]];
    for (const [m, d] of days) {
      const r = dayDecor(new Date(2026, m - 1, d));
      for (const text of [r.greeting?.text, r.bubble?.name, r.bubble?.sub]) {
        if (!text) continue;
        for (const lang of ["english", "turkish"] as const) {
          expect(translations[lang][text.key], `${lang} ${text.key}`).toBeTruthy();
        }
      }
    }
    for (let m = 1; m <= 12; m++) {
      expect(translations.english[`decor.month.${m}`]).toBeTruthy();
      expect(translations.turkish[`decor.month.${m}`]).toBeTruthy();
    }
  });
});

describe("GreetingLine and the opening", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 29, 12));
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
    useDecorMoments.setState({ opening: null });
  });

  it("waits while the launch's opening is still being decided", () => {
    useDecorMoments.setState({ opening: null, openingDecided: false });
    render(<GreetingLine />);
    expect(document.querySelector("[data-greeting]")).toBeNull();
    act(() => useDecorMoments.setState({ openingDecided: true }));
    expect(document.querySelector("[data-greeting]")).not.toBeNull();
  });

  it("waits until the opening is over", () => {
    useDecorMoments.setState({ opening: { kind: "oct29", heroHidden: true, quietHidden: true, quick: false } });
    const { container } = render(<GreetingLine />);
    expect(container.querySelector("[data-greeting]")).toBeNull();
    act(() => useDecorMoments.setState({ opening: null }));
    expect(container.querySelector("[data-greeting]")).not.toBeNull();
  });
});

describe("GreetingLine and the 09.05 standstill", () => {
  beforeEach(() => {
    // The launch has decided about its opening (the trigger is not mounted here).
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 9, 5, 10));
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
    useDecorMoments.setState({ standstill: false });
  });

  it("steps aside for the minute", () => {
    const { container } = render(<GreetingLine />);
    const el = () => container.querySelector("[data-greeting]") as HTMLElement;
    expect(el().dataset.standstill).toBeUndefined();
    act(() => useDecorMoments.setState({ standstill: true }));
    expect(el().dataset.standstill).toBe("true");
    act(() => useDecorMoments.setState({ standstill: false }));
    expect(el().dataset.standstill).toBeUndefined();
  });
});

describe("GreetingLine on New Year's Eve", () => {
  beforeEach(() => {
    useDecorMoments.setState({ openingDecided: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 57));
    setApp({ decorations: true, reduceMotion: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setApp(null);
    useDecorMoments.setState({ countdown: null, newYear: null });
  });
  const line = () => document.querySelector("[data-greeting]") as HTMLElement;

  it("counts in Turkish with a gold number", () => {
    useMenuStore.setState({ language: "turkish" });
    useDecorMoments.setState({ countdown: 3 });
    render(<GreetingLine />);
    expect(line().textContent).toBe("Yeni yıla 3");
    const n = line().querySelector("[data-countdown-n]") as HTMLElement;
    expect(n.textContent).toBe("3");
    expect(n.style.color).toBe("rgb(224, 184, 90)");
    expect(line().querySelector('[data-icon="spark"]')).not.toBeNull();
  });

  it("and in English", () => {
    useMenuStore.setState({ language: "english" });
    useDecorMoments.setState({ countdown: 3 });
    render(<GreetingLine />);
    expect(line().textContent).toBe("New Year in 3");
  });

  it("without a count it greets the new year", () => {
    useMenuStore.setState({ language: "turkish" });
    render(<GreetingLine />);
    expect(line().textContent).toBe("Mutlu yıllar · 2027");
  });
});
