/**
 * BlazeZoneX — single source of truth for every limit in the app.
 *
 * The storage ceiling is an APPLICATION limit (our own policy), not the
 * provider's allowance. Supabase Free gives 1 GB of object storage; we hold
 * 100 MiB of that back as safety headroom for objects orphaned by a failed
 * sweep or an upload racing an eviction, and expose the remaining 900 MiB.
 *
 * Because space is released the moment the recipient confirms (or the 12 h
 * timer fires), that 900 MiB is *reusable*: you can send far more than 900 MiB
 * in total per day as long as you delete what you have already received.
 */

/** 900 MiB — how much of the provider's 1 GB we are willing to fill. */
export const MAX_TOTAL_BYTES = 900 * 1024 * 1024; // 943,718,400 bytes

/** Measured from real Supabase Free projects: the reported storage size of a
 *  few hundred objects can exceed their byte total by ~25 %. We assume the
 *  worst case (provider counts ~1.5x what we store) and refuse any single
 *  upload larger than this, so even that inflated figure stays under the 1 GB
 *  allowance without ever needing a paid plan. */
export const MAX_UPLOAD_BYTES = 600 * 1024 * 1024; // 629,145,600 bytes

/** The provider caps a single stored object on the free plan, so big videos
 *  are stored as a sequence of chunks that are re-assembled byte-for-byte. */
export const CHUNK_SIZE = 32 * 1024 * 1024; // 32 MiB — safely under the 50 MB object cap

export const MAX_FILES_PER_TRANSFER = 10;
/** No single file may exceed one transfer's worth of upload. */
export const MAX_FILE_BYTES = MAX_UPLOAD_BYTES;

export const RETENTION_HOURS = 12;
export const UPLOAD_WINDOW_MINUTES = 45;

/** Signed download URLs / grants are deliberately short lived. */
export const GRANT_TTL_SECONDS = 45 * 60;
export const SIGNED_DOWNLOAD_TTL_SECONDS = 60 * 60;
export const SIGNED_UPLOAD_TTL_SECONDS = 30 * 60;

export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 128;

/** Storage bucket name (private, no anon policies). */
export const BUCKET = 'clipbridge-files';

export const RATE_LIMITS = {
  createTransfer: { limit: 12, windowSeconds: 3600 },
  unlock: { limit: 25, windowSeconds: 600 },
  manifest: { limit: 300, windowSeconds: 600 },
  confirm: { limit: 40, windowSeconds: 600 },
  ownerDelete: { limit: 30, windowSeconds: 3600 },
  uploadUrls: { limit: 400, windowSeconds: 3600 },
} as const;

export const MAX_FAILED_UNLOCKS = 12;

export function formatBytes(bytes: number, opts: { precise?: boolean } = {}): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const decimals = opts.precise ? 2 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unit]}`;
}

/** Bytes still available under the storage ceiling. */
export function availableBytes(snapshot: { maxBytes: number; reservedBytes: number; storedBytes: number }): number {
  return Math.max(0, snapshot.maxBytes - snapshot.reservedBytes - snapshot.storedBytes);
}

/** Split a file into the exact list of chunk byte ranges it will occupy. */
export function planChunks(sizeBytes: number, chunkSize = CHUNK_SIZE): Array<{ index: number; offset: number; size: number }> {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return [];
  const chunks: Array<{ index: number; offset: number; size: number }> = [];
  let offset = 0;
  let index = 0;
  while (offset < sizeBytes) {
    const size = Math.min(chunkSize, sizeBytes - offset);
    chunks.push({ index, offset, size });
    offset += size;
    index += 1;
  }
  return chunks;
}

export function chunkCount(sizeBytes: number, chunkSize = CHUNK_SIZE): number {
  return Math.max(1, Math.ceil(sizeBytes / chunkSize));
}

export function isValidPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Keep the recipient's download name identical (Unicode preserved) but strip
 *  path separators and control characters so it can never escape a directory. */
export function sanitizeFileName(name: unknown, fallback = 'clip.mp4'): string {
  if (typeof name !== 'string') return fallback;
  let cleaned = name.replace(CONTROL_CHARS, '').replace(/[\\/]+/g, '-').trim();
  cleaned = cleaned.replace(/^\.+/, '').slice(0, 180).trim();
  if (!cleaned) return fallback;
  return cleaned;
}

const ALLOWED_VIDEO_EXTENSIONS = new Set([
  'mov', 'mp4', 'm4v', 'qt', 'hevc', 'h265', 'h264', 'avi', 'mkv', 'webm', '3gp', 'ts', 'mts', 'm2ts', 'mpeg', 'mpg', 'dv', 'insv', 'lrv',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'jpe', 'png', 'heic', 'heif', 'webp', 'gif', 'avif', 'bmp', 'tif', 'tiff',
]);

function fileExtension(name: string): string {
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

function hasAcceptableType(type: string, allowed: readonly string[], prefix: string): boolean {
  if (!type) return true; // iOS often reports an empty type for MOV/HDR clips and HEIC photos
  if (type.startsWith(prefix)) return true;
  return allowed.includes(type);
}

/** iPhone/Android recordings use a wide, inconsistent set of MIME types. We
 *  accept video/*, application/octet-stream and known Apple/QuickTime types,
 *  and additionally require a plausible video file extension. Never transcode. */
export function isAcceptableVideo(file: { name: string; type?: string }): boolean {
  if (!ALLOWED_VIDEO_EXTENSIONS.has(fileExtension(file.name))) return false;
  const type = (file.type || '').toLowerCase();
  return hasAcceptableType(
    type,
    [
      'application/octet-stream',
      'application/mp4',
      'application/quicktime',
      'application/x-m4v',
      'application/vnd.apple.mpegurl',
      'binary/octet-stream',
    ],
    'video/',
  );
}

/** Photos travel through exactly the same byte-preserving pipeline as videos:
 *  same chunking, same checksums, same private bucket, same 12-hour expiry.
 *  Only the extension allow-list and MIME check differ. */
export function isAcceptableImage(file: { name: string; type?: string }): boolean {
  if (!ALLOWED_IMAGE_EXTENSIONS.has(fileExtension(file.name))) return false;
  const type = (file.type || '').toLowerCase();
  return hasAcceptableType(type, ['application/octet-stream', 'binary/octet-stream'], 'image/');
}

/** A transfer may mix videos and photos freely. */
export function isAcceptableMedia(file: { name: string; type?: string }): boolean {
  return isAcceptableVideo(file) || isAcceptableImage(file);
}

/** Loose check used for UI chrome (icons, labels): a file counts as a photo
 *  if its MIME type says so, or — when the type is missing/generic — if the
 *  extension looks like one. */
export function isImageFile(file: { name: string; type?: string }): boolean {
  if ((file.type || '').toLowerCase().startsWith('image/')) return true;
  return ALLOWED_IMAGE_EXTENSIONS.has(fileExtension(file.name));
}

export function normalizeMime(type: string | undefined, name: string): string {
  const type2 = (type || '').toLowerCase().trim();
  if (type2 && type2 !== 'application/octet-stream' && type2 !== 'binary/octet-stream') return type2.slice(0, 120);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const map: Record<string, string> = {
    mov: 'video/quicktime',
    qt: 'video/quicktime',
    mp4: 'video/mp4',
    m4v: 'video/x-m4v',
    hevc: 'video/hevc',
    h265: 'video/hevc',
    h264: 'video/h264',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    avi: 'video/x-msvideo',
    '3gp': 'video/3gpp',
    mts: 'video/mp2t',
    m2ts: 'video/mp2t',
    ts: 'video/mp2t',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    jpe: 'image/jpeg',
    png: 'image/png',
    heic: 'image/heic',
    heif: 'image/heif',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
  };
  return map[ext] ?? 'application/octet-stream';
}

export function objectPathFor(transferUuid: string, fileUuid: string, chunkIndex: number): string {
  return `t/${transferUuid}/${fileUuid}/${String(chunkIndex).padStart(4, '0')}`;
}
