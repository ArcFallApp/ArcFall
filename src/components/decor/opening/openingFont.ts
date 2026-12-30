// Special Elite, only the letters of the opening words (assets/decor/KAYNAK.txt, Apache 2.0).
import fontUrl from "../../../../assets/decor/special-elite-soz.woff2?url";

export const OPENING_FONT = "ArcSoz";

let loading: Promise<void> | null = null;

/** Loads the typewriter face once. A failure is swallowed: the words then use a system face. */
export function loadOpeningFont(): Promise<void> {
  loading ??= (async () => {
    try {
      const face = new FontFace(OPENING_FONT, `url(${fontUrl})`);
      await face.load();
      document.fonts.add(face);
    } catch {
      /* system face */
    }
  })();
  return loading;
}
