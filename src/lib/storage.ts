import { BUCKET } from './config';
import { assertConfigured, serverEnv } from './env';

/**
 * Supabase Storage REST adapter (S3-compatible object store on the free plan).
 *
 * Everything here is server-side only. Browsers never see the service role
 * key: they receive either a signed upload URL (write once to one object path)
 * or a signed download URL (read one object, expires quickly).
 */

export class StorageError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = 'StorageError';
    this.status = status;
  }
}

interface StorageResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  text: string;
}

async function storageFetch<T>(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<StorageResponse<T>> {
  assertConfigured();
  const key = serverEnv.serviceRoleKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${serverEnv.supabaseUrl}/storage/v1${path}`, {
      ...init,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: controller.signal,
      cache: 'no-store',
    });
    const text = await res.text();
    let data: T | null = null;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch {
    throw new StorageError('Object store unreachable', 503);
  } finally {
    clearTimeout(timer);
  }
}

function absolute(storagePathOrUrl: string): string {
  if (/^https?:\/\//i.test(storagePathOrUrl)) return storagePathOrUrl;
  const prefix = storagePathOrUrl.startsWith('/storage/v1') ? '' : '/storage/v1';
  return `${serverEnv.supabaseUrl}${prefix}${storagePathOrUrl}`;
}

/**
 * Short-lived upload URL for a single chunk object.
 *
 * `upsert` matters: a segment whose PUT reached storage but whose response was
 * lost (or a finalize that failed afterwards) already has an object at this
 * path, and storage answers a plain signing request for an existing path with
 * 400. Resuming must be able to overwrite its own segment, so we always ask for
 * upsert-capable URLs.
 */
export async function createSignedUploadUrl(objectPath: string, options: { upsert?: boolean } = {}): Promise<string> {
  const upsert = options.upsert !== false;
  const res = await storageFetch<{ url?: string; signedUrl?: string; token?: string; error?: string }>(
    `/object/upload/sign/${BUCKET}/${encodePath(objectPath)}`,
    {
      method: 'POST',
      body: JSON.stringify({ upsert }),
      headers: upsert ? { 'x-upsert': 'true' } : undefined,
    },
  );
  if (!res.ok || !res.data) {
    throw new StorageError(`Could not create upload URL (${res.status})`, 502);
  }
  const raw = res.data.url || res.data.signedUrl;
  if (!raw) throw new StorageError('Upload URL missing from storage response', 502);
  return absolute(raw);
}

/** Short-lived read URL for a single object. */
export async function createSignedDownloadUrl(objectPath: string, expiresInSeconds: number): Promise<string> {
  const res = await storageFetch<{ signedURL?: string; signedUrl?: string }>(
    `/object/sign/${BUCKET}/${encodePath(objectPath)}`,
    { method: 'POST', body: JSON.stringify({ expiresIn: Math.max(60, Math.floor(expiresInSeconds)) }) },
  );
  if (!res.ok || !res.data) {
    throw new StorageError(`Could not create download URL (${res.status})`, 502);
  }
  const raw = res.data.signedURL || res.data.signedUrl;
  if (!raw) throw new StorageError('Download URL missing from storage response', 502);
  return absolute(raw);
}

export interface ObjectInfo {
  exists: boolean;
  size: number | null;
  contentType: string | null;
}

/** HEAD an object to prove it physically exists before we trust an upload. */
export async function getObjectInfo(objectPath: string): Promise<ObjectInfo> {
  assertConfigured();
  const key = serverEnv.serviceRoleKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${serverEnv.supabaseUrl}/storage/v1/object/${BUCKET}/${encodePath(objectPath)}`, {
      method: 'HEAD',
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (res.status === 400 || res.status === 404) return { exists: false, size: null, contentType: null };
    if (!res.ok) throw new StorageError(`HEAD failed (${res.status})`, 502);
    const length = res.headers.get('content-length');
    return {
      exists: true,
      size: length ? Number(length) : null,
      contentType: res.headers.get('content-type'),
    };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('Object store unreachable', 503);
  } finally {
    clearTimeout(timer);
  }
}

/** Delete objects by exact path. Returns the paths the provider confirmed. */
export async function deleteObjects(objectPaths: string[]): Promise<{ deleted: string[]; failed: string[] }> {
  const unique = Array.from(new Set(objectPaths.filter(Boolean)));
  if (unique.length === 0) return { deleted: [], failed: [] };
  const res = await storageFetch<Array<{ name?: string; error?: string }>>(`/object/${BUCKET}`, {
    method: 'DELETE',
    body: JSON.stringify({ prefixes: unique }),
  }, 25_000);

  // Supabase returns 200 with a per-object status list; 4xx/5xx is a hard fail.
  if (!res.ok) return { deleted: [], failed: unique };
  if (Array.isArray(res.data)) {
    const failed = new Set<string>();
    for (const entry of res.data) {
      if (entry?.error) {
        // name is returned as "bucket/path" — normalise back to the object path
        const name = typeof entry.name === 'string' ? entry.name : '';
        const path = name.startsWith(`${BUCKET}/`) ? name.slice(BUCKET.length + 1) : name;
        if (path) failed.add(path);
      }
    }
    return { deleted: unique.filter((p) => !failed.has(p)), failed: Array.from(failed) };
  }
  return { deleted: unique, failed: [] };
}

function encodePath(objectPath: string): string {
  return objectPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** Public URL shape used by the service worker directly (never logged). */
export function storagePublicBase(): string {
  return `${serverEnv.supabaseUrl}/storage/v1/object/public/${BUCKET}`;
}
