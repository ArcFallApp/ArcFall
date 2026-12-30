import { settingsErrorMessage } from "../../lib/settingsErrorMessage";

// Rust's follow refusals (follow/service.rs, follow_commands.rs) in the interface language; the
// folder and profile refusals are the settings ones. Unknown texts are shown as they are.
const FOLLOW_ERRORS: Record<string, string> = {
  "already followed": "follow.errors.alreadyFollowed",
  limit: "follow.errors.limit",
  "not a channel": "follow.errors.notChannel"
};

export function followErrorMessage(err: unknown, translate: (key: string) => string): string {
  const raw = err instanceof Error ? err.message : String(err);
  const key = FOLLOW_ERRORS[raw];
  if (key) return translate(key);
  return settingsErrorMessage(raw, translate) ?? raw;
}
