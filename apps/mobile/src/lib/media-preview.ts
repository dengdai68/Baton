export const maxPreviewBytes = 500 * 1024 * 1024;
type MediaMetadata = { audio?: boolean; video?: boolean; bytes?: number };

/** Choose a native player only for a server-validated media header and a known, bounded download. */
export function mediaPreviewKind(file: MediaMetadata): 'audio' | 'video' | 'large' | null {
  if (!file.audio && !file.video) return null;
  if (file.bytes === undefined || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > maxPreviewBytes) return 'large';
  return file.audio ? 'audio' : 'video';
}
