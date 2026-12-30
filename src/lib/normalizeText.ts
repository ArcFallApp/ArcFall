export const normalizeText = (value: string, locale: string = "en") => {
  if (!value) return "";

  const lowered = value.toLocaleLowerCase(locale);

  // Strip combining marks so accented and non-accented queries match.
  return lowered.normalize("NFKD").replace(/\p{M}+/gu, "");
};
