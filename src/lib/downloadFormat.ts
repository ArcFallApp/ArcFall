// A download's format is the file it makes: a profile's audio format, "mp4", a recode/remux
// target (mkv, webm, mov, …) or a chosen format's container. Only audio ones get the music icon.
const AUDIO = new Set(["mp3", "m4a", "opus", "flac", "wav", "best", "aac", "ogg", "oga", "weba", "alac", "mka"]);

/** Whether a download's format is an audio file. An audio-only webm choice counts as video: its
 * container cannot tell (the card shows its thumbnail anyway). */
export function isAudioFormat(format: string): boolean {
  return AUDIO.has(format.toLowerCase());
}
