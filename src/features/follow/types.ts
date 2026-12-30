// Channel follow data as Rust sends it (src-tauri/src/follow/model.rs, commands/follow_commands.rs):
// camelCase, enums externally tagged ("h1", { days: 7 }, { custom: path }, { error: msg }).
import { z } from "zod";

export const followIntervalSchema = z.enum(["m30", "h1", "h3", "h6", "d1"]);
export const pauseChoiceSchema = z.union([z.object({ days: z.number().int() }), z.literal("untilResumed")]);
export const folderChoiceSchema = z.union([
  z.literal("channelSubfolder"),
  z.literal("downloadFolder"),
  z.object({ custom: z.string() })
]);
export const oldVideosSchema = z.enum(["onlyNew", "last5", "all"]);
export const videoStateSchema = z.union([
  z.enum(["done", "downloading", "queued", "beforeAdd", "liveWaiting", "pausedWindow", "pendingDecision"]),
  z.object({ error: z.string() })
]);

export const videoRowSchema = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string().nullable().default(null),
  thumb: z.string().nullable().default(null),
  /** Unix seconds. */
  published: z.number().nullable().default(null),
  state: videoStateSchema,
  jobId: z.string().nullable().default(null)
});

export const pauseSchema = z.object({
  since: z.number(),
  /** Unix seconds; null = until the user resumes it. */
  until: z.number().nullable().default(null)
});

export const followChannelSchema = z.object({
  key: z.string(),
  url: z.string(),
  site: z.string(),
  ytChannelId: z.string().nullable().default(null),
  name: z.string(),
  avatar: z.string().nullable().default(null),
  profileId: z.string(),
  folder: folderChoiceSchema,
  shorts: z.boolean(),
  liveRecordings: z.boolean(),
  paused: pauseSchema.nullable().default(null),
  addedAt: z.number(),
  lastCheck: z.number().nullable().default(null),
  /** "blocked" / "profileMissing" / "interrupted" or yt-dlp's own message. */
  lastError: z.string().nullable().default(null),
  unseenBadge: z.number().int(),
  videos: z.array(videoRowSchema)
});

export const followStateSchema = z.object({
  version: z.number(),
  interval: followIntervalSchema,
  trayHintShown: z.boolean(),
  channels: z.array(followChannelSchema)
});

export const channelInfoSchema = z.object({
  name: z.string(),
  channelId: z.string().nullable().default(null),
  site: z.string(),
  avatar: z.string().nullable().default(null),
  count: z.number().nullable().default(null)
});

export const followProbeSchema = z.object({
  info: channelInfoSchema,
  templateMakesFolder: z.boolean(),
  followed: z.boolean()
});

export const followAddRequestSchema = z.object({
  url: z.string().min(1),
  profileId: z.string().min(1),
  oldVideos: oldVideosSchema,
  shorts: z.boolean(),
  liveRecordings: z.boolean(),
  folder: folderChoiceSchema
});

export const channelPatchSchema = z.object({
  profileId: z.string().min(1).optional(),
  folder: folderChoiceSchema.optional(),
  shorts: z.boolean().optional(),
  liveRecordings: z.boolean().optional()
});

export type FollowInterval = z.infer<typeof followIntervalSchema>;
export type PauseChoice = z.infer<typeof pauseChoiceSchema>;
export type FolderChoice = z.infer<typeof folderChoiceSchema>;
export type OldVideos = z.infer<typeof oldVideosSchema>;
export type VideoState = z.infer<typeof videoStateSchema>;
export type VideoRow = z.infer<typeof videoRowSchema>;
export type FollowChannel = z.infer<typeof followChannelSchema>;
export type FollowState = z.infer<typeof followStateSchema>;
export type ChannelInfo = z.infer<typeof channelInfoSchema>;
export type FollowProbe = z.infer<typeof followProbeSchema>;
export type FollowAddRequest = z.infer<typeof followAddRequestSchema>;
export type ChannelPatch = z.infer<typeof channelPatchSchema>;
