import { reportError } from "../../lib/errorHandler";
import { releaseNotesSchema, type ReleaseNotes } from "./whatsNewModel";

/** Keeps the files that match the schema; reports the others and leaves them out. */
export const parseReleaseNotes = (
  modules: Record<string, unknown>,
  onInvalid: (path: string, error: unknown) => void
): ReleaseNotes[] => {
  const notes: ReleaseNotes[] = [];
  for (const [path, data] of Object.entries(modules)) {
    const parsed = releaseNotesSchema.safeParse(data);
    if (parsed.success) notes.push(parsed.data);
    else onInvalid(path, parsed.error);
  }
  return notes;
};

/** The release notes bundled from releases/*.json. */
export const loadReleaseNotes = (): ReleaseNotes[] =>
  parseReleaseNotes(import.meta.glob("../../../releases/*.json", { eager: true, import: "default" }), (path, error) =>
    reportError(error, { source: "whatsNew", info: path })
  );
