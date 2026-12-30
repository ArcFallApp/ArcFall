// ArcFall's own pages. The app opens these by exact match only: keep them in step with
// APP_PROJECT_URLS in src-tauri/src/security/external_link_policy.rs (a test checks it).
export const PROJECT_LINKS = {
  repo: "https://github.com/ArcFallApp/ArcFall",
  newIssue: "https://github.com/ArcFallApp/ArcFall/issues/new/choose",
  releases: "https://github.com/ArcFallApp/ArcFall/releases",
  author: "https://github.com/mergenworks"
} as const;

export const AUTHOR_NAME = "mergenworks";
