import { randomUUID } from 'node:crypto';
import {
  CHUNK_SIZE,
  MAX_FAILED_UNLOCKS,
  MAX_FILES_PER_TRANSFER,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_BYTES,
  RETENTION_HOURS,
  SIGNED_DOWNLOAD_TTL_SECONDS,
  SIGNED_UPLOAD_TTL_SECONDS,
  UPLOAD_WINDOW_MINUTES,
  availableBytes,
  formatBytes,
  isValidPassword,
  isAcceptableMedia,
  normalizeMime,
  objectPathFor,
  planChunks,
  sanitizeFileName,
} from './config';
import { hashPassword, randomToken, safeEqual, sha256Hex, signGrant, verifyGrant, verifyPassword } from './crypto';
import {
  CapacitySnapshot,
  ChunkRow,
  DbError,
  FileRow,
  TABLES,
  TransferRow,
  insert,
  remove,
  rpc,
  select,
  selectOne,
  update,
} from './db';
import { AppError, Errors } from './errors';
import { deleteObjects, getObjectInfo, createSignedDownloadUrl, createSignedUploadUrl } from './storage';
import { GRANT_TTL_SECONDS, RATE_LIMITS } from './config';
import { serverEnv } from './env';

/* ------------------------------------------------------------------ helpers */

export interface FileInput {
  name: string;
  size: number;
  type?: string;
}

export function fingerprint(value: string): string {
  return sha256Hex(`clipbridge:${value}`).slice(0, 32);
}

/** Fixed-window limiter backed by one atomic SQL upsert. Fail-open so a
 *  database hiccup cannot lock every user out; every call is attributed. */
export async function rateLimit(kind: keyof typeof RATE_LIMITS, subject: string): Promise<boolean> {
  const cfg = RATE_LIMITS[kind];
  const bucket = `${kind}:${fingerprint(subject)}`;
  try {
    return await rpc<boolean>('cliphub_rate_limit', {
      p_bucket: bucket,
      p_limit: cfg.limit,
      p_window_seconds: cfg.windowSeconds,
    });
  } catch (error) {
    console.error('[clipbridge] rate limiter unavailable', (error as Error).message);
    return true;
  }
}

async function readCapacity(): Promise<CapacitySnapshot> {
  const snapshot = await rpc<CapacitySnapshot>('cliphub_capacity_snapshot');
  if (!snapshot) throw Errors.server('Capacity ledger unavailable');
  return snapshot;
}

/**
 * Keep the ledger's ceiling in step with `MAX_TOTAL_BYTES`.
 *
 * The ceiling has to live in Postgres (reservations are row-locked there), but
 * it is a policy number that belongs with the rest of the limits in
 * `config.ts`. Whenever the app notices a mismatch — for instance right after
 * the ceiling was raised, and the SQL in `0003_raise_capacity.sql` has not been
 * run by hand yet — it asks the database to adopt the configured value once.
 * Tolerant by design: a schema without `set_capacity_bytes` simply keeps its
 * current ceiling and everything else continues to work.
 */
let ceilingSyncAt = 0;

export async function getCapacity(): Promise<CapacitySnapshot> {
  const snapshot = await readCapacity();
  if (snapshot.maxBytes === MAX_TOTAL_BYTES) return snapshot;
  if (Date.now() - ceilingSyncAt < 60_000) return snapshot;

  ceilingSyncAt = Date.now();
  try {
    const updated = await rpc<CapacitySnapshot>('cliphub_set_capacity_bytes', { p_max_bytes: MAX_TOTAL_BYTES });
    console.info('[clipbridge] capacity ceiling aligned', { from: snapshot.maxBytes, to: MAX_TOTAL_BYTES });
    return updated ?? snapshot;
  } catch (error) {
    console.warn('[clipbridge] could not align the capacity ceiling', (error as Error).message);
    return snapshot;
  }
}

export async function logEvent(transferId: string | null, kind: string, detail: Record<string, unknown> = {}): Promise<void> {
  try {
    await insert(TABLES.events, {
      transfer_id: transferId,
      kind,
      detail: { ...detail, at: new Date().toISOString() },
    });
  } catch (error) {
    console.error('[clipbridge] event log failed', (error as Error).message);
  }
}

export async function findTransfer(publicId: string): Promise<TransferRow | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(publicId)) return null;
  return selectOne<TransferRow>(TABLES.transfers, `public_id=eq.${encodeURIComponent(publicId)}&select=*&limit=1`);
}

async function findTransferById(id: string): Promise<TransferRow | null> {
  return selectOne<TransferRow>(TABLES.transfers, `id=eq.${id}&select=*&limit=1`);
}

export async function listFiles(transferId: string): Promise<FileRow[]> {
  return select<FileRow>(TABLES.files, `transfer_id=eq.${transferId}&select=*&order=position.asc`);
}

export async function listChunks(transferId: string): Promise<ChunkRow[]> {
  return select<ChunkRow>(TABLES.chunks, `transfer_id=eq.${transferId}&select=*&order=idx.asc`);
}

function isExpired(transfer: TransferRow): boolean {
  return new Date(transfer.expires_at).getTime() <= Date.now();
}

function uploadWindowClosed(transfer: TransferRow): boolean {
  return new Date(transfer.upload_deadline).getTime() <= Date.now();
}

/* ------------------------------------------------------------ create/upload */

export interface CreateTransferInput {
  files: FileInput[];
  password: string;
  ip: string;
  userAgent?: string;
}

export interface CreateTransferResult {
  publicId: string;
  uploadToken: string;
  expiresAt: string;
  uploadDeadline: string;
  chunkSize: number;
  totalBytes: number;
  capacity: CapacitySnapshot;
  files: Array<{ id: string; name: string; size: number; mime: string; chunkCount: number }>;
}

export async function createTransfer(input: CreateTransferInput): Promise<CreateTransferResult> {
  const { files, password, ip } = input;

  if (!Array.isArray(files) || files.length === 0) throw Errors.badRequest('Select at least one video or photo.');
  if (files.length > MAX_FILES_PER_TRANSFER) {
    throw Errors.badRequest(`A transfer can hold at most ${MAX_FILES_PER_TRANSFER} files.`);
  }
  if (!isValidPassword(password)) throw Errors.badRequest('Choose a password with at least 6 characters.');

  const normalised: Array<{ name: string; size: number; mime: string }> = [];
  let totalBytes = 0;

  for (const raw of files) {
    const size = Number(raw?.size);
    if (!Number.isFinite(size) || size <= 0) throw Errors.badRequest('A selected file has an invalid size.');
    if (size > MAX_FILE_BYTES) {
      throw Errors.tooLarge(
        `"${String(raw?.name).slice(0, 80)}" is larger than the ${formatBytes(MAX_FILE_BYTES)} per-upload limit.`,
        { maxFileBytes: MAX_FILE_BYTES },
      );
    }
    if (!isAcceptableMedia({ name: String(raw?.name ?? ''), type: raw?.type })) {
      throw Errors.badRequest(`"${String(raw?.name).slice(0, 80)}" is not a supported video or photo file.`);
    }
    const name = sanitizeFileName(raw?.name);
    normalised.push({ name, size, mime: normalizeMime(raw?.type, name) });
    totalBytes += size;
  }

  if (totalBytes > MAX_UPLOAD_BYTES) {
    throw Errors.tooLarge(
      `This transfer is larger than the ${formatBytes(MAX_UPLOAD_BYTES)} per-upload limit. Send it in two transfers, or lower the size.`,
      { totalBytes, maxUploadBytes: MAX_UPLOAD_BYTES },
    );
  }

  if (!(await rateLimit('createTransfer', ip))) {
    throw Errors.tooMany('Too many transfers created from this network. Try again later.');
  }

  // Server-side capacity decision (never trust the browser's estimate).
  const snapshot = await getCapacity();
  if (availableBytes(snapshot) < totalBytes) {
    throw Errors.capacity('There is not enough storage available right now for this transfer.', {
      availableBytes: availableBytes(snapshot),
      requestedBytes: totalBytes,
      maxBytes: snapshot.maxBytes,
    });
  }

  const transferId = randomUUID();
  const publicId = randomToken(18);
  const uploadToken = randomToken(32);
  const passwordHash = await hashPassword(password);
  const now = Date.now();
  const expiresAt = new Date(now + RETENTION_HOURS * 3600 * 1000).toISOString();
  const uploadDeadline = new Date(now + UPLOAD_WINDOW_MINUTES * 60 * 1000).toISOString();

  await insert(TABLES.transfers, {
    id: transferId,
    public_id: publicId,
    upload_secret_hash: sha256Hex(uploadToken),
    password_hash: passwordHash,
    status: 'uploading',
    chunk_size: CHUNK_SIZE,
    file_count: normalised.length,
    declared_bytes: totalBytes,
    upload_deadline: uploadDeadline,
    expires_at: expiresAt,
    client_fingerprint: fingerprint(`${ip}:${input.userAgent ?? ''}`),
  });

  const reserved = await rpc<boolean>('cliphub_reserve_storage', { p_transfer: transferId, p_bytes: totalBytes });
  if (!reserved) {
    await remove(TABLES.transfers, `id=eq.${transferId}`);
    const fresh = await getCapacity().catch(() => snapshot);
    throw Errors.capacity('Another transfer just took the remaining space. Storage is reserved per upload.', {
      availableBytes: availableBytes(fresh),
      requestedBytes: totalBytes,
      maxBytes: fresh.maxBytes,
    });
  }

  const fileRows: FileRow[] = normalised.map((file, index) => ({
    id: randomUUID(),
    transfer_id: transferId,
    position: index,
    name: file.name,
    mime: file.mime,
    size_bytes: file.size,
    chunk_count: planChunks(file.size).length,
    sha256: null,
    status: 'pending',
    verified_at: null,
    deleted_at: null,
  }));

  const chunkRows = fileRows.flatMap((file) =>
    planChunks(file.size_bytes).map((chunk) => ({
      file_id: file.id,
      transfer_id: transferId,
      idx: chunk.index,
      offset_bytes: chunk.offset,
      size_bytes: chunk.size,
      object_path: objectPathFor(transferId, file.id, chunk.index),
      status: 'pending' as const,
    })),
  );

  await insert(TABLES.files, fileRows.map((f) => ({ ...f })));
  // insert chunks in batches to keep request bodies modest
  for (let i = 0; i < chunkRows.length; i += 100) {
    await insert(TABLES.chunks, chunkRows.slice(i, i + 100));
  }

  await logEvent(transferId, 'transfer.created', { files: fileRows.length, bytes: totalBytes });

  const capacity = await getCapacity().catch(() => snapshot);

  return {
    publicId,
    uploadToken,
    expiresAt,
    uploadDeadline,
    chunkSize: CHUNK_SIZE,
    totalBytes,
    capacity,
    files: fileRows.map((file) => ({
      id: file.id,
      name: file.name,
      size: file.size_bytes,
      mime: file.mime,
      chunkCount: file.chunk_count,
    })),
  };
}

async function authorizeUploader(publicId: string, uploadToken: string): Promise<TransferRow> {
  if (typeof uploadToken !== 'string' || uploadToken.length < 16 || uploadToken.length > 256) {
    throw Errors.unauthorized();
  }
  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound();
  if (!safeEqual(sha256Hex(uploadToken), transfer.upload_secret_hash)) throw Errors.unauthorized();
  return transfer;
}

export interface UploadUrlRequest {
  fileId: string;
  fromChunk?: number;
  toChunk?: number;
}

export async function issueUploadUrls(publicId: string, uploadToken: string, request: UploadUrlRequest) {
  const transfer = await authorizeUploader(publicId, uploadToken);
  if (transfer.status !== 'uploading') {
    throw Errors.conflict('This upload has already been finalised or cancelled.', { status: transfer.status });
  }
  if (uploadWindowClosed(transfer)) {
    throw Errors.gone('The upload window for this transfer has closed.', 'upload_window_closed');
  }

  const file = await selectOne<FileRow>(TABLES.files, `id=eq.${encodeURIComponent(request.fileId)}&transfer_id=eq.${transfer.id}&select=*`);
  if (!file) throw Errors.notFound('File not found in this transfer.');

  const chunks = await select<ChunkRow>(
    TABLES.chunks,
    `file_id=eq.${file.id}&transfer_id=eq.${transfer.id}&select=*&order=idx.asc`,
  );

  const from = Number.isFinite(request.fromChunk) ? Math.max(0, Number(request.fromChunk)) : 0;
  const to = Number.isFinite(request.toChunk) ? Math.min(Number(request.toChunk), chunks.length - 1) : chunks.length - 1;
  const slice = chunks.filter((chunk) => chunk.idx >= from && chunk.idx <= to).slice(0, 64);

  const urls = [];
  for (const chunk of slice) {
    const url = await createSignedUploadUrl(chunk.object_path);
    urls.push({
      index: chunk.idx,
      offset: chunk.offset_bytes,
      size: chunk.size_bytes,
      path: chunk.object_path,
      url,
      expiresIn: SIGNED_UPLOAD_TTL_SECONDS,
    });
  }

  const allowed = await rateLimit('uploadUrls', `${publicId}:${sha256Hex(uploadToken).slice(0, 12)}`);
  if (!allowed) throw Errors.tooMany('Too many upload URL requests. Slow down.');

  return { fileId: file.id, chunkSize: transfer.chunk_size, urls };
}

export interface FinalizeChunkInput {
  index: number;
  sha256?: string;
}

export interface FinalizeFileInput {
  fileId: string;
  sha256?: string;
  size?: number;
  chunks?: FinalizeChunkInput[];
}

export interface FinalizeResult {
  publicId: string;
  status: 'ready';
  totalBytes: number;
  expiresAt: string;
  files: Array<{ id: string; name: string; size: number; sha256: string | null }>;
  capacity: CapacitySnapshot;
}

export async function finalizeUpload(publicId: string, uploadToken: string, files: FinalizeFileInput[]): Promise<FinalizeResult> {
  const transfer = await authorizeUploader(publicId, uploadToken);

  if (transfer.status === 'ready') {
    // idempotent replay
    const existing = await listFiles(transfer.id);
    return {
      publicId,
      status: 'ready',
      totalBytes: transfer.stored_bytes,
      expiresAt: transfer.expires_at,
      files: existing.map((f) => ({ id: f.id, name: f.name, size: f.size_bytes, sha256: f.sha256 })),
      capacity: await getCapacity(),
    };
  }
  if (transfer.status !== 'uploading') {
    throw Errors.gone('This transfer can no longer be finalised.', 'transfer_closed');
  }
  if (uploadWindowClosed(transfer)) throw Errors.gone('The upload window has closed.', 'upload_window_closed');

  const fileRows = await listFiles(transfer.id);
  if (fileRows.length === 0) throw Errors.server('Transfer has no files');

  const chunkRows = await listChunks(transfer.id);
  const declaredByFile = new Map(fileRows.map((f) => [f.id, f]));

  // 1. Reject client claims that do not match what the server recorded.
  if (!Array.isArray(files) || files.length !== fileRows.length) {
    throw Errors.badRequest('Every file in this transfer must be finalised.');
  }
  for (const input of files) {
    const file = declaredByFile.get(input.fileId);
    if (!file) throw Errors.forbidden('File does not belong to this transfer.');
    if (input.size !== undefined && Number(input.size) !== file.size_bytes) {
      throw Errors.conflict('Reported file size does not match the reserved size.', { fileId: file.id });
    }
  }

  // 2. Physically verify every object with the provider (size must match exactly).
  const missing: Array<{ fileId: string; index: number; reason: string }> = [];
  const concurrency = 6;
  for (let i = 0; i < chunkRows.length; i += concurrency) {
    const batch = chunkRows.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (chunk) => {
        try {
          const info = await getObjectInfo(chunk.object_path);
          if (!info.exists) return { chunk, reason: 'missing' as const };
          if (info.size !== null && info.size !== chunk.size_bytes) return { chunk, reason: 'size_mismatch' as const };
          return { chunk, reason: null };
        } catch {
          return { chunk, reason: 'unreachable' as const };
        }
      }),
    );
    for (const result of results) {
      if (result.reason) {
        missing.push({ fileId: result.chunk.file_id, index: result.chunk.idx, reason: result.reason });
      }
    }
  }

  if (missing.length > 0) {
    throw Errors.conflict('Some parts of the upload did not reach storage. Resume the upload and try again.', {
      missing: missing.slice(0, 50),
      missingCount: missing.length,
    });
  }

  // 3. Persist the client-computed digests (used to verify downloads later).
  const declaredChunks = new Map<string, string>();
  for (const file of files) {
    for (const chunk of file.chunks ?? []) {
      if (typeof chunk?.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(chunk.sha256) && Number.isInteger(chunk.index)) {
        declaredChunks.set(`${file.fileId}:${chunk.index}`, chunk.sha256.toLowerCase());
      }
    }
  }
  for (const chunk of chunkRows) {
    const digest = declaredChunks.get(`${chunk.file_id}:${chunk.idx}`);
    if (digest) {
      await update(TABLES.chunks, `id=eq.${chunk.id}`, { sha256: digest, status: 'verified' });
    } else {
      await update(TABLES.chunks, `id=eq.${chunk.id}`, { status: 'verified' });
    }
  }

  const verifiedFiles = [];
  for (const file of files) {
    const row = declaredByFile.get(file.fileId)!;
    const digest = typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(file.sha256) ? file.sha256.toLowerCase() : null;
    await update(TABLES.files, `id=eq.${row.id}`, { status: 'verified', sha256: digest, verified_at: new Date().toISOString() });
    verifiedFiles.push({ id: row.id, name: row.name, size: row.size_bytes, sha256: digest });
  }

  const totalStored = fileRows.reduce((sum, file) => sum + Number(file.size_bytes), 0);
  const committed = await rpc<boolean>('cliphub_commit_storage', { p_transfer: transfer.id, p_stored_bytes: totalStored });
  if (!committed) throw Errors.server('Could not commit reserved storage.');

  await logEvent(transfer.id, 'transfer.ready', { bytes: totalStored, files: fileRows.length });

  return {
    publicId,
    status: 'ready',
    totalBytes: totalStored,
    expiresAt: transfer.expires_at,
    files: verifiedFiles,
    capacity: await getCapacity(),
  };
}

/* -------------------------------------------------------------- unlock/get */

export interface UnlockResult {
  grant: string;
  grantExpiresAt: string;
  expiresAt: string;
  createdAt: string;
  files: Array<{ id: string; name: string; mime: string; size: number; sha256: string | null }>;
  totalBytes: number;
}

export async function unlockTransfer(publicId: string, password: string, ip: string): Promise<UnlockResult> {
  const transfer = await findTransfer(publicId);
  if (!transfer || transfer.status === 'deleted' || transfer.status === 'failed') throw Errors.notFound();

  if (transfer.status === 'uploading') {
    throw Errors.gone('This transfer is still uploading. Try again in a moment.', 'not_ready');
  }
  if (transfer.status === 'expired' || isExpired(transfer)) {
    throw Errors.gone('This transfer has expired and its files have been deleted.');
  }
  if (transfer.status !== 'ready') throw Errors.gone('This transfer is no longer available.', 'unavailable');

  const [perTransfer, perIp] = await Promise.all([
    rateLimit('unlock', `t:${publicId}`),
    rateLimit('unlock', `ip:${ip}`),
  ]);
  if (!perTransfer || !perIp) throw Errors.tooMany('Too many password attempts. Please wait a few minutes.');

  const ok = await verifyPassword(password, transfer.password_hash);
  if (!ok) {
    await update(TABLES.transfers, `id=eq.${transfer.id}`, { failed_attempts: transfer.failed_attempts + 1 });
    await logEvent(transfer.id, 'unlock.failed', { attempts: transfer.failed_attempts + 1 });
    if (transfer.failed_attempts + 1 >= MAX_FAILED_UNLOCKS) {
      throw Errors.tooMany('Too many incorrect passwords for this transfer. It is temporarily locked.');
    }
    throw Errors.unauthorized('That password is not correct.');
  }

  await update(TABLES.transfers, `id=eq.${transfer.id}`, {
    failed_attempts: 0,
    last_unlocked_at: new Date().toISOString(),
  });
  await logEvent(transfer.id, 'unlock.ok', { ip: fingerprint(ip) });

  const files = await listFiles(transfer.id);
  const usable = files.filter((file) => file.status !== 'deleted');
  if (usable.length === 0) throw Errors.gone('All files in this transfer have already been deleted.', 'empty');

  const now = Math.floor(Date.now() / 1000);
  const grant = signGrant(
    { t: publicId, iat: now, exp: now + GRANT_TTL_SECONDS, n: randomToken(12), p: 'download' },
    serverEnv.signingSecret,
  );

  return {
    grant,
    grantExpiresAt: new Date((now + GRANT_TTL_SECONDS) * 1000).toISOString(),
    expiresAt: transfer.expires_at,
    createdAt: transfer.created_at,
    files: usable.map((file) => ({
      id: file.id,
      name: file.name,
      mime: file.mime,
      size: Number(file.size_bytes),
      sha256: file.sha256,
    })),
    totalBytes: usable.reduce((sum, file) => sum + Number(file.size_bytes), 0),
  };
}

/** Validate a grant without minting any signed URLs (used to restore a
 *  recipient session after a page reload). */
export async function getSession(publicId: string, grant: string) {
  const payload = verifyGrant(grant, serverEnv.signingSecret);
  if (!payload || payload.t !== publicId) throw Errors.unauthorized('This download session has expired. Enter the password again.');

  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound();
  if (transfer.status === 'deleted' || transfer.status === 'failed' || transfer.status === 'expired' || isExpired(transfer)) {
    throw Errors.gone('This transfer has expired and its files have been deleted.');
  }
  if (transfer.status !== 'ready') throw Errors.gone('This transfer is not available.', 'unavailable');

  const files = (await listFiles(transfer.id)).filter((file) => file.status !== 'deleted');
  if (files.length === 0) throw Errors.gone('All files in this transfer have already been deleted.', 'empty');

  return {
    grantExpiresAt: new Date(payload.exp * 1000).toISOString(),
    expiresAt: transfer.expires_at,
    createdAt: transfer.created_at,
    files: files.map((file) => ({
      id: file.id,
      name: file.name,
      mime: file.mime,
      size: Number(file.size_bytes),
      sha256: file.sha256,
    })),
    totalBytes: files.reduce((sum, file) => sum + Number(file.size_bytes), 0),
  };
}

/** Non-sensitive shape of a transfer, safe to show before unlocking. */
export async function peekTransfer(publicId: string) {
  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound('This transfer does not exist or was already deleted.');
  const files = await listFiles(transfer.id);
  const live = files.filter((file) => file.status !== 'deleted');
  const expired =
    transfer.status === 'expired' || transfer.status === 'deleted' || transfer.status === 'failed' || isExpired(transfer);

  return {
    publicId: transfer.public_id,
    status: expired ? 'expired' : transfer.status,
    fileCount: live.length,
    totalBytes: live.reduce((sum, file) => sum + Number(file.size_bytes), 0),
    expiresAt: transfer.expires_at,
    createdAt: transfer.created_at,
    recipientConfirmedAt: transfer.recipient_confirmed_at,
    ready: transfer.status === 'ready' && !expired,
  };
}

export interface ManifestResult {
  publicId: string;
  expiresAt: string;
  files: Array<{
    id: string;
    name: string;
    mime: string;
    size: number;
    sha256: string | null;
    chunks: Array<{ index: number; offset: number; size: number; sha256: string | null; url: string }>;
  }>;
}

export async function getManifest(publicId: string, grant: string, ip: string, fileId?: string): Promise<ManifestResult> {
  const payload = verifyGrant(grant, serverEnv.signingSecret);
  if (!payload || payload.t !== publicId) throw Errors.unauthorized('This download link is invalid or has timed out.');
  if (payload.p !== 'download' && payload.p !== 'stream') throw Errors.forbidden();

  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound();
  if (transfer.status === 'deleted' || transfer.status === 'failed' || transfer.status === 'expired' || isExpired(transfer)) {
    throw Errors.gone('This transfer has expired and its files have been deleted.');
  }
  if (transfer.status !== 'ready') throw Errors.gone('This transfer is not available.', 'unavailable');

  const allowed = await rateLimit('manifest', `ip:${ip}`);
  if (!allowed) throw Errors.tooMany('Too many download requests. Please wait a moment.');

  const files = (await listFiles(transfer.id)).filter((file) => file.status !== 'deleted' && (!fileId || file.id === fileId));
  if (files.length === 0) throw Errors.gone('These files have already been deleted.', 'empty');

  const chunks = await listChunks(transfer.id);
  const byFile = new Map<string, ChunkRow[]>();
  for (const chunk of chunks) {
    const list = byFile.get(chunk.file_id) ?? [];
    list.push(chunk);
    byFile.set(chunk.file_id, list);
  }

  const out: ManifestResult['files'] = [];
  for (const file of files) {
    const list = (byFile.get(file.id) ?? []).sort((a, b) => a.idx - b.idx);
    if (list.length === 0) continue;
    const signed = [];
    for (const chunk of list) {
      const url = await createSignedDownloadUrl(chunk.object_path, SIGNED_DOWNLOAD_TTL_SECONDS);
      signed.push({
        index: chunk.idx,
        offset: Number(chunk.offset_bytes),
        size: Number(chunk.size_bytes),
        sha256: chunk.sha256,
        url,
      });
    }
    out.push({
      id: file.id,
      name: file.name,
      mime: file.mime,
      size: Number(file.size_bytes),
      sha256: file.sha256,
      chunks: signed,
    });
  }

  return { publicId, expiresAt: transfer.expires_at, files: out };
}

/* ------------------------------------------------------------------ delete */

export interface ConfirmResult {
  deletedFiles: string[];
  remainingFiles: number;
  transferDeleted: boolean;
  capacity: CapacitySnapshot;
}

export async function confirmDownload(publicId: string, grant: string, fileIds: string[]): Promise<ConfirmResult> {
  const payload = verifyGrant(grant, serverEnv.signingSecret);
  if (!payload || payload.t !== publicId) throw Errors.unauthorized('This download session is invalid.');

  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound();
  if (transfer.status === 'deleted') throw Errors.gone('This transfer has already been deleted.', 'deleted');
  if (transfer.status !== 'ready') throw Errors.gone('This transfer is no longer available.', 'unavailable');

  const requested = Array.isArray(fileIds) ? fileIds.filter((id): id is string => typeof id === 'string') : [];
  if (requested.length === 0) throw Errors.badRequest('No files were specified for confirmation.');

  // Ownership check: only rows that belong to THIS transfer are ever touched.
  const files = (await listFiles(transfer.id)).filter((file) => requested.includes(file.id));
  if (files.length !== requested.length) throw Errors.forbidden('One or more files do not belong to this transfer.');

  const chunks = await listChunks(transfer.id);
  const paths = chunks.filter((chunk) => files.some((file) => file.id === chunk.file_id)).map((chunk) => chunk.object_path);

  const deletion = await deleteObjects(paths);
  if (deletion.failed.length > 0) {
    await logEvent(transfer.id, 'delete.partial', { failed: deletion.failed.length });
    throw Errors.storage('Storage did not confirm deletion for every part. Nothing was released; please retry.');
  }

  const nowIso = new Date().toISOString();
  for (const file of files) {
    await update(TABLES.files, `id=eq.${file.id}&transfer_id=eq.${transfer.id}`, { status: 'deleted', deleted_at: nowIso });
  }
  await update(TABLES.chunks, `transfer_id=eq.${transfer.id}&file_id=in.(${files.map((f) => f.id).join(',')})`, { status: 'deleted' });

  const remaining = (await listFiles(transfer.id)).filter((file) => file.status !== 'deleted');
  let transferDeleted = false;

  if (remaining.length === 0) {
    await update(TABLES.transfers, `id=eq.${transfer.id}`, { recipient_confirmed_at: nowIso });
    await rpc('cliphub_finalize_purge', { p_transfer: transfer.id, p_reason: 'recipient_confirmed' });
    transferDeleted = true;
    await logEvent(transfer.id, 'transfer.deleted', { reason: 'recipient_confirmed' });
  } else {
    await logEvent(transfer.id, 'files.confirmed', { files: files.length, remaining: remaining.length });
  }

  return {
    deletedFiles: files.map((file) => file.id),
    remainingFiles: remaining.length,
    transferDeleted,
    capacity: await getCapacity(),
  };
}

export interface PurgeOutcome {
  transferId: string;
  publicId: string;
  ok: boolean;
  reason: string;
  bytesReleased: number;
  failedPaths: number;
}

/** Delete every object for a transfer, then release accounting. Idempotent and
 *  safe to retry: accounting is only released once storage confirms deletion. */
export async function purgeTransfer(transferId: string, reason: string): Promise<PurgeOutcome> {
  const transfer = await findTransferById(transferId);
  if (!transfer) return { transferId, publicId: '', ok: true, reason: `${reason}:missing`, bytesReleased: 0, failedPaths: 0 };
  if (transfer.status === 'deleted') {
    return { transferId, publicId: transfer.public_id, ok: true, reason: `${reason}:already_deleted`, bytesReleased: 0, failedPaths: 0 };
  }

  // Claim the row so concurrent sweeps cannot double-release capacity.
  const claimed = await update<TransferRow>(TABLES.transfers, `id=eq.${transferId}&status=neq.deleted&status=neq.purging`, {
    status: 'purging',
    delete_reason: reason,
    purge_attempts: transfer.purge_attempts + 1,
  });
  if (claimed.length === 0 && transfer.status !== 'purging') {
    return { transferId, publicId: transfer.public_id, ok: false, reason: `${reason}:busy`, bytesReleased: 0, failedPaths: 0 };
  }

  const chunks = await listChunks(transferId);
  const deletion = await deleteObjects(chunks.map((chunk) => chunk.object_path));

  if (deletion.failed.length > 0) {
    await rpc('cliphub_defer_purge', { p_transfer: transferId, p_reason: `${reason}:storage_failed` });
    await logEvent(transferId, 'purge.deferred', { failed: deletion.failed.length, reason });
    return {
      transferId,
      publicId: transfer.public_id,
      ok: false,
      reason: `${reason}:storage_failed`,
      bytesReleased: 0,
      failedPaths: deletion.failed.length,
    };
  }

  if (Number(transfer.reserved_bytes) > 0) {
    await rpc('cliphub_release_reservation', { p_transfer: transferId });
  }
  await rpc('cliphub_finalize_purge', { p_transfer: transferId, p_reason: reason });
  await logEvent(transferId, 'purge.done', { reason, bytes: Number(transfer.stored_bytes) });

  return {
    transferId,
    publicId: transfer.public_id,
    ok: true,
    reason,
    bytesReleased: Number(transfer.stored_bytes),
    failedPaths: 0,
  };
}

export async function ownerDelete(publicId: string, uploadToken: string): Promise<PurgeOutcome> {
  const transfer = await authorizeUploader(publicId, uploadToken);
  const allowed = await rateLimit('ownerDelete', publicId);
  if (!allowed) throw Errors.tooMany('Too many delete requests.');
  if (transfer.status === 'deleted') return { transferId: transfer.id, publicId, ok: true, reason: 'owner_deleted:already', bytesReleased: 0, failedPaths: 0 };
  return purgeTransfer(transfer.id, 'owner_deleted');
}

/* -------------------------------------------------------------- cleanup job */

export interface CleanupSummary {
  claimed: number;
  purged: PurgeOutcome[];
  failed: number;
  rateLimitsRemoved: number;
  eventsRemoved: number;
  capacity: CapacitySnapshot;
}

export async function runCleanup(limit = 25): Promise<CleanupSummary> {
  const claimed = await rpc<TransferRow[]>('cliphub_claim_for_purge', { p_limit: Math.max(1, Math.min(limit, 100)) });
  const outcomes: PurgeOutcome[] = [];

  for (const transfer of claimed ?? []) {
    const reason = transfer.status === 'purging' && Number(transfer.reserved_bytes) > 0 ? 'abandoned_upload' : 'expired';
    const outcome = await purgeTransfer(transfer.id, transfer.delete_reason && transfer.delete_reason !== 'purge_failed' ? transfer.delete_reason : reason);
    outcomes.push(outcome);
  }

  const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const eventCutoff = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  let rateLimitsRemoved = 0;
  let eventsRemoved = 0;
  try {
    await remove(TABLES.rateLimits, `window_start=lt.${cutoff}`);
    rateLimitsRemoved = 1;
  } catch {
    /* best effort */
  }
  try {
    await remove(TABLES.events, `created_at=lt.${eventCutoff}`);
    eventsRemoved = 1;
  } catch {
    /* best effort */
  }

  return {
    claimed: claimed?.length ?? 0,
    purged: outcomes,
    failed: outcomes.filter((o) => !o.ok).length,
    rateLimitsRemoved,
    eventsRemoved,
    capacity: await getCapacity(),
  };
}

/** Called when a visitor hits an expired link: recycle it now instead of
 *  waiting for the next sweep (best effort, never blocks the response). */
export async function lazyExpire(publicId: string): Promise<void> {
  try {
    const transfer = await findTransfer(publicId);
    if (!transfer) return;
    const expired = isExpired(transfer) || (transfer.status === 'uploading' && uploadWindowClosed(transfer));
    if (!expired) return;
    await purgeTransfer(transfer.id, transfer.status === 'uploading' ? 'abandoned_upload' : 'expired');
  } catch (error) {
    console.error('[clipbridge] lazy expire failed', (error as Error).message);
  }
}

/** Owner-scoped summary: requires the uploader's bearer token. */
export async function ownerSummary(publicId: string, uploadToken: string) {
  const transfer = await authorizeUploader(publicId, uploadToken);
  return summariseTransfer(transfer);
}

export async function transferSummary(publicId: string) {
  const transfer = await findTransfer(publicId);
  if (!transfer) throw Errors.notFound();
  return summariseTransfer(transfer);
}

async function summariseTransfer(transfer: TransferRow) {
  const files = await listFiles(transfer.id);
  return {
    publicId: transfer.public_id,
    status: transfer.status,
    createdAt: transfer.created_at,
    expiresAt: transfer.expires_at,
    uploadDeadline: transfer.upload_deadline,
    totalBytes: Number(transfer.stored_bytes || transfer.declared_bytes),
    deleteReason: transfer.delete_reason,
    recipientConfirmedAt: transfer.recipient_confirmed_at,
    files: files.map((file) => ({
      id: file.id,
      name: file.name,
      size: Number(file.size_bytes),
      mime: file.mime,
      sha256: file.sha256,
      status: file.status,
    })),
  };
}

export { DbError };
