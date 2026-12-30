// The browser stand-in's (no ArcFall app, `npm run dev:renderer`) rule checks: the same limits and
// English texts as Rust's settings/url_rules.rs, so the panel shows the same refusals in dev.
// A regex is checked with the browser's own RegExp, close to (not the same as) Rust's syntax.
import type { UrlRule } from "./types";

const MAX_URL_RULES = 100;
const MAX_RULE_PATTERN_CHARS = 300;
const MAX_RULE_LABEL_CHARS = 60;

type RuleText = { label: string; pattern: string; kind: UrlRule["kind"]; profileId: string };

const regexCompiles = (pattern: string) => {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
};

const samePattern = (rule: UrlRule, kind: UrlRule["kind"], pattern: string) =>
  rule.kind === kind && (kind === "regex" ? rule.pattern === pattern : rule.pattern.toLowerCase() === pattern.toLowerCase());

/** Rust's refusal text for this rule, or null when it would be accepted. */
export function browserRuleError(
  rules: UrlRule[],
  profiles: Array<{ id: string }>,
  next: RuleText,
  // `checkProfile: false`: an edit that keeps the profile (a rule whose profile was deleted stays
  // editable until it is bound to another one, as in Rust).
  opts: { exceptId?: string; adding?: boolean; checkProfile?: boolean } = {}
): string | null {
  if (opts.adding && rules.length >= MAX_URL_RULES) return `There can be at most ${MAX_URL_RULES} rules; delete one first.`;
  if (opts.checkProfile !== false && !profiles.some(p => p.id === next.profileId)) return "profile not found";
  const pattern = next.pattern.trim();
  if (!pattern) return "The pattern is empty.";
  if ([...pattern].length > MAX_RULE_PATTERN_CHARS) return "The pattern is too long.";
  if ([...next.label.trim()].length > MAX_RULE_LABEL_CHARS) return "The label is too long.";
  if (next.kind === "regex" && !regexCompiles(pattern)) return "This is not a valid regular expression.";
  if (rules.some(r => r.id !== opts.exceptId && samePattern(r, next.kind, pattern))) return "This pattern is already in the list.";
  return null;
}
