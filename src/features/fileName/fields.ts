// The file-name box's field table, the same file Rust reads (src-tauri/src/download/file_name_fields.rs).
import table from "./fields.json";

export type FieldGroup = "common" | "general" | "playlist" | "chapter" | "episode" | "track" | "section";
export type FieldType = "date" | "numeric" | "boolean" | "list" | "string" | "quality";

export type FieldDef = {
  key: string;
  /** The yt-dlp field expression. */
  expr: string;
  group: FieldGroup;
  type: FieldType;
  /** Written plainly (NA when missing); the rest only with a value. */
  required: boolean;
  /** A numeric field yt-dlp may give as a float: padding is written as {:0N.0f}, not {:0Nd}. */
  float?: boolean;
  /** The example name's value. */
  sample: string;
};

export const FIELDS = table as FieldDef[];

/** The menu's group order. */
export const GROUPS: FieldGroup[] = ["common", "general", "playlist", "chapter", "episode", "track", "section"];

const byKey = new Map(FIELDS.map(f => [f.key, f]));

export const fieldByKey = (key: string): FieldDef | undefined => byKey.get(key);
