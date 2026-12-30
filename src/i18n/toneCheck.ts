// Finds the formal "siz" address in Turkish text, so the app can keep
// one informal "sen" voice. The -in imperative ("seçin") is not looked
// for: it reads the same as a noun's possessive ("Kendi yazın").

const SIZ_PRONOUN = /^siz(ler)?(e|i|in|de|den|ce|le|inle|lerle|inki\p{L}*)?$/u;
const SIZ_SUFFIX = /[aeıioöuü]n[ıiuü]z/;
// Stems that only look like a -nız ending; what follows them is still checked.
const SIZ_LOOKALIKE_STEM = /^(deniz|henüz|önizle)/;
// Placeholders ({size}) are not Turkish.
const PLACEHOLDER = /\{[^}]*\}/g;
// yt-dlp fields (res,vcodec:h264,+size) glue words with , : or +.
const GLUED = /[\w)][,:+]\S|^\+/;
// An ASCII piece of a glued run is a code field: "size" there is not "siz+e".
const ASCII_ONLY = /^[\x00-\x7F]*$/;

/** Decor greetings keep their set phrases ("Bayramınız kutlu olsun"). */
export const TONE_EXEMPT_KEY = /^decor\.[^.]+\.greet$/;

/** The words in `text` that speak with "siz", in order; `[]` if none. */
export function findSizForms(text: string): string[] {
  const found: string[] = [];
  for (const token of text.replace(PLACEHOLDER, " ").split(/\s+/)) {
    const glued = GLUED.test(token);
    for (const piece of glued ? token.split(/[,:+]/) : [token]) {
      const code = glued && ASCII_ONLY.test(piece);
      for (const word of piece.match(/\p{L}+/gu) ?? []) {
        if (speaksWithSiz(word.toLocaleLowerCase("tr"), code)) found.push(word);
      }
    }
  }
  return found;
}

function speaksWithSiz(lower: string, code: boolean): boolean {
  return (
    (!code && (lower === "lütfen" || SIZ_PRONOUN.test(lower))) ||
    SIZ_SUFFIX.test(lower.replace(SIZ_LOOKALIKE_STEM, ""))
  );
}
