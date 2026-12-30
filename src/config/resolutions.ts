import type { TFunction } from "../hooks/useI18n";
import qualityValues from "./quality-values.json";

type ResolutionOption = {
  key: string;
  value: string;
  labelKey: string;
  fallback: string;
  // A short name for the quality button on the main screen; long presets do not fit there.
  shortKey?: string;
  shortFallback?: string;
};

const RESOLUTION_LABELS: Omit<ResolutionOption, "value">[] = [
  {
    key: "best_default",
    labelKey: "resolution.bestDefault",
    fallback: "Best Available (single file if possible, otherwise merged) (default)",
    shortKey: "resolution.short.bestDefault",
    shortFallback: "Best"
  },
  {
    key: "best_video_audio",
    labelKey: "resolution.bestVideoAudio",
    fallback: "Highest Quality Video and Audio",
    shortKey: "resolution.short.bestVideoAudio",
    shortFallback: "Video + Audio"
  },
  {
    key: "best_mp4",
    labelKey: "resolution.bestMp4",
    fallback: "Best Quality Video and Audio in MP4 format",
    shortKey: "resolution.short.bestMp4",
    shortFallback: "MP4"
  },
  {
    key: "best_video_only",
    labelKey: "resolution.bestVideoOnly",
    fallback: "Highest Quality Video Only (no audio)",
    shortKey: "resolution.short.bestVideoOnly",
    shortFallback: "Video only"
  },
  {
    key: "worst_video_only",
    labelKey: "resolution.worstVideoOnly",
    fallback: "Lowest Quality Video Only (no audio)",
    shortKey: "resolution.short.worstVideoOnly",
    shortFallback: "Lowest video"
  },
  { key: "2160p", labelKey: "resolution.2160p", fallback: "4K" },
  { key: "1440p", labelKey: "resolution.1440p", fallback: "2K" },
  { key: "1080p", labelKey: "resolution.1080p", fallback: "1080p" },
  { key: "720p", labelKey: "resolution.720p", fallback: "720p" },
  { key: "480p", labelKey: "resolution.480p", fallback: "480p" },
  { key: "360p", labelKey: "resolution.360p", fallback: "360p" },
  { key: "240p", labelKey: "resolution.240p", fallback: "240p" },
  { key: "144p", labelKey: "resolution.144p", fallback: "144p" }
];

// The values come from quality-values.json, the list Rust also validates against (settings/model.rs).
export const QUALITY_VALUES: string[] = qualityValues;

export const RESOLUTION_OPTIONS: ResolutionOption[] = RESOLUTION_LABELS.map((label, i) => ({ ...label, value: QUALITY_VALUES[i] }));

export const buildResolutionOptions = (t: TFunction) =>
  RESOLUTION_OPTIONS.map(opt => ({
    value: opt.value,
    label: t(opt.labelKey, opt.fallback)
  }));

export const getResolutionLabel = (value: string, t: TFunction): string => {
  const found = RESOLUTION_OPTIONS.find(opt => opt.value === value);
  if (!found) return value;
  return t(found.labelKey, found.fallback);
};

export const getResolutionShortLabel = (value: string, t: TFunction): string => {
  const found = RESOLUTION_OPTIONS.find(opt => opt.value === value);
  if (!found) return value;
  if (found.shortKey) return t(found.shortKey, found.shortFallback);
  return t(found.labelKey, found.fallback);
};
