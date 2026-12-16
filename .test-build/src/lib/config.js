"use strict";
/**
 * ClipBridge — single source of truth for every limit in the app.
 *
 * The 400 MB ceiling is an APPLICATION limit (our own policy), not the
 * provider's allowance. See docs/FREE_TIER.md for the provider numbers.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_FAILED_UNLOCKS = exports.RATE_LIMITS = exports.BUCKET = exports.MAX_PASSWORD_LENGTH = exports.MIN_PASSWORD_LENGTH = exports.SIGNED_UPLOAD_TTL_SECONDS = exports.SIGNED_DOWNLOAD_TTL_SECONDS = exports.GRANT_TTL_SECONDS = exports.UPLOAD_WINDOW_MINUTES = exports.RETENTION_HOURS = exports.MAX_FILE_BYTES = exports.MAX_FILES_PER_TRANSFER = exports.CHUNK_SIZE = exports.MAX_TOTAL_BYTES = void 0;
exports.formatBytes = formatBytes;
exports.availableBytes = availableBytes;
exports.planChunks = planChunks;
exports.chunkCount = chunkCount;
exports.isValidPassword = isValidPassword;
exports.sanitizeFileName = sanitizeFileName;
exports.isAcceptableVideo = isAcceptableVideo;
exports.normalizeMime = normalizeMime;
exports.objectPathFor = objectPathFor;
exports.MAX_TOTAL_BYTES = 400 * 1024 * 1024; // 419,430,400 bytes
/** The provider caps a single stored object on the free plan, so big videos
 *  are stored as a sequence of chunks that are re-assembled byte-for-byte. */
exports.CHUNK_SIZE = 32 * 1024 * 1024; // 32 MiB — safely under the 50 MB object cap
exports.MAX_FILES_PER_TRANSFER = 10;
exports.MAX_FILE_BYTES = exports.MAX_TOTAL_BYTES;
exports.RETENTION_HOURS = 12;
exports.UPLOAD_WINDOW_MINUTES = 45;
/** Signed download URLs / grants are deliberately short lived. */
exports.GRANT_TTL_SECONDS = 45 * 60;
exports.SIGNED_DOWNLOAD_TTL_SECONDS = 60 * 60;
exports.SIGNED_UPLOAD_TTL_SECONDS = 30 * 60;
exports.MIN_PASSWORD_LENGTH = 6;
exports.MAX_PASSWORD_LENGTH = 128;
/** Storage bucket name (private, no anon policies). */
exports.BUCKET = 'clipbridge-files';
exports.RATE_LIMITS = {
    createTransfer: { limit: 12, windowSeconds: 3600 },
    unlock: { limit: 25, windowSeconds: 600 },
    manifest: { limit: 300, windowSeconds: 600 },
    confirm: { limit: 40, windowSeconds: 600 },
    ownerDelete: { limit: 30, windowSeconds: 3600 },
    uploadUrls: { limit: 400, windowSeconds: 3600 },
};
exports.MAX_FAILED_UNLOCKS = 12;
function formatBytes(bytes, opts = {}) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '0 B';
    if (bytes < 1024)
        return `${bytes} B`;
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
/** Bytes still available under the 400 MB ceiling. */
function availableBytes(snapshot) {
    return Math.max(0, snapshot.maxBytes - snapshot.reservedBytes - snapshot.storedBytes);
}
/** Split a file into the exact list of chunk byte ranges it will occupy. */
function planChunks(sizeBytes, chunkSize = exports.CHUNK_SIZE) {
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0)
        return [];
    const chunks = [];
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
function chunkCount(sizeBytes, chunkSize = exports.CHUNK_SIZE) {
    return Math.max(1, Math.ceil(sizeBytes / chunkSize));
}
function isValidPassword(password) {
    return typeof password === 'string' && password.length >= exports.MIN_PASSWORD_LENGTH && password.length <= exports.MAX_PASSWORD_LENGTH;
}
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
/** Keep the recipient's download name identical (Unicode preserved) but strip
 *  path separators and control characters so it can never escape a directory. */
function sanitizeFileName(name, fallback = 'clip.mp4') {
    if (typeof name !== 'string')
        return fallback;
    let cleaned = name.replace(CONTROL_CHARS, '').replace(/[\\/]+/g, '-').trim();
    cleaned = cleaned.replace(/^\.+/, '').slice(0, 180).trim();
    if (!cleaned)
        return fallback;
    return cleaned;
}
const ALLOWED_EXTENSIONS = new Set([
    'mov', 'mp4', 'm4v', 'qt', 'hevc', 'h265', 'h264', 'avi', 'mkv', 'webm', '3gp', 'ts', 'mts', 'm2ts', 'mpeg', 'mpg', 'dv', 'insv', 'lrv',
]);
/** iPhone/Android recordings use a wide, inconsistent set of MIME types. We
 *  accept video/*, application/octet-stream and known Apple/QuickTime types,
 *  and additionally require a plausible video file extension. Never transcode. */
function isAcceptableVideo(file) {
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    if (!ALLOWED_EXTENSIONS.has(ext))
        return false;
    const type = (file.type || '').toLowerCase();
    if (!type)
        return true; // iOS often reports an empty type for MOV/HDR clips
    if (type.startsWith('video/'))
        return true;
    return [
        'application/octet-stream',
        'application/mp4',
        'application/quicktime',
        'application/x-m4v',
        'application/vnd.apple.mpegurl',
        'binary/octet-stream',
    ].includes(type);
}
function normalizeMime(type, name) {
    const type2 = (type || '').toLowerCase().trim();
    if (type2 && type2 !== 'application/octet-stream' && type2 !== 'binary/octet-stream')
        return type2.slice(0, 120);
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    const map = {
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
    };
    return map[ext] ?? 'application/octet-stream';
}
function objectPathFor(transferUuid, fileUuid, chunkIndex) {
    return `t/${transferUuid}/${fileUuid}/${String(chunkIndex).padStart(4, '0')}`;
}
