export type ProfileOption = { id: string; name: string };

/**
 * The profile menu's filter: a profile matches when its name holds the text anywhere (case
 * ignored). Default stays on top when it matches, then names that start with the text, then the
 * rest, each group in the stored order.
 */
export function filterProfiles(options: ProfileOption[], filter: string): ProfileOption[] {
  const needle = filter.trim().toLowerCase();
  if (!needle) return options;
  const matches = options.filter(p => p.name.toLowerCase().includes(needle));
  const rank = (p: ProfileOption) => (p.id === "default" ? 0 : p.name.toLowerCase().startsWith(needle) ? 1 : 2);
  return matches.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(x => x.p);
}
