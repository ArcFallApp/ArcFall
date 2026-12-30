import { describe, expect, it } from "vitest";
import { findSizForms, TONE_EXEMPT_KEY } from "./toneCheck";

describe("findSizForms", () => {
  it("flags 'Lütfen' but not the -in imperative", () => {
    expect(findSizForms("Lütfen geçerli bir klasör seçin.")).toEqual(["Lütfen"]);
  });

  it("flags -nız possessives and -siniz verbs", () => {
    expect(findSizForms("Ayarlarınızı değiştirebilirsiniz.")).toEqual([
      "Ayarlarınızı",
      "değiştirebilirsiniz",
    ]);
    expect(findSizForms("Emin misiniz?")).toEqual(["misiniz"]);
  });

  it("still flags words followed by a comma or colon", () => {
    expect(findSizForms("Dosyanız, ayarlarınız: hazır")).toEqual([
      "Dosyanız",
      "ayarlarınız",
    ]);
  });

  it("still flags Turkish words glued to a comma, colon or plus", () => {
    expect(findSizForms("Dosyanız,ayarlarınız:hazır+listeniz")).toEqual([
      "Dosyanız",
      "ayarlarınız",
      "listeniz",
    ]);
  });

  it("flags siz endings after a look-alike stem", () => {
    expect(
      findSizForms("önizlemeniz, önizlemenizi, denizleriniz ve önizleyiniz"),
    ).toEqual(["önizlemeniz", "önizlemenizi", "denizleriniz", "önizleyiniz"]);
  });

  it("flags inflected and plural siz pronouns", () => {
    expect(
      findSizForms("Sizinle olacak; sizler, sizlere, sizinki ve sizlerle"),
    ).toEqual(["Sizinle", "sizler", "sizlere", "sizinki", "sizlerle"]);
  });

  it("flags the siz pronoun forms", () => {
    expect(findSizForms("Dosyanız ve sizin listeniz")).toEqual([
      "Dosyanız",
      "sizin",
      "listeniz",
    ]);
  });

  it("leaves sen, plural-we, deniz and impersonal text alone", () => {
    for (const text of [
      "Yalnız ses",
      "Bayramımız Kutlu Olsun",
      "Deniz kenarı",
      "Kendi yazın",
      "İndirmeler bitince kurulur",
      "Canlı yayın henüz başlamadı",
      "Önizleme",
      "Toplam: {size}",
      "ör. res,vcodec:h264,+size.",
    ]) {
      expect(findSizForms(text)).toEqual([]);
    }
  });
});

describe("TONE_EXEMPT_KEY", () => {
  it("covers only the decor greetings", () => {
    expect(TONE_EXEMPT_KEY.test("decor.mar21.greet")).toBe(true);
    expect(TONE_EXEMPT_KEY.test("decor.newYear.summary")).toBe(false);
  });
});
