import { assertConfigured, serverEnv } from './env';

/**
 * Minimal PostgREST client. Only the service role key is ever used, and it
 * never leaves the server. All tables live in the `public` schema with a
 * `cliphub_` prefix, RLS enabled and zero policies — PostgREST cannot reach
 * them with the anon key, but service_role bypasses RLS.
 */

export class DbError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly detail?: string;
  constructor(message: string, status: number, code?: string, detail?: string) {
    super(message);
    this.name = 'DbError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const TIMEOUT_MS = 12_000;

function headers(): Record<string, string> {
  const key = serverEnv.serviceRoleKey;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'Accept-Profile': 'public',
    'Content-Profile': 'public',
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  assertConfigured();
  const url = `${serverEnv.supabaseUrl}/rest/v1${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { ...headers(), ...(init.headers as Record<string, string> | undefined) },
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    throw new DbError(`Database unreachable: ${(error as Error).message}`, 503, 'network');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    let message = `Database request failed (${res.status})`;
    let code: string | undefined;
    let detail: string | undefined;
    try {
      const body = (await res.json()) as { message?: string; code?: string; details?: string; hint?: string };
      if (body?.message) message = body.message;
      code = body?.code;
      detail = body?.details || body?.hint;
    } catch {
      /* ignore non-json error bodies */
    }
    throw new DbError(message, res.status, code, detail);
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

/* -------------------------------------------------------------- primitives */

export async function select<T>(table: string, query: string): Promise<T[]> {
  return (await request<T[]>(`/${table}?${query}`, { method: 'GET' })) ?? [];
}

export async function selectOne<T>(table: string, query: string): Promise<T | null> {
  const rows = await select<T>(table, query);
  return rows[0] ?? null;
}

export async function insert<T>(table: string, row: Record<string, unknown> | Record<string, unknown>[]): Promise<T[]> {
  return (
    (await request<T[]>(`/${table}`, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    })) ?? []
  );
}

export async function update<T>(table: string, query: string, patch: Record<string, unknown>): Promise<T[]> {
  return (
    (await request<T[]>(`/${table}?${query}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(patch),
    })) ?? []
  );
}

export async function remove(table: string, query: string): Promise<void> {
  await request<void>(`/${table}?${query}`, { method: 'DELETE' });
}

export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  return request<T>(`/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
}

/* ------------------------------------------------------------- row models */

export type TransferStatus = 'uploading' | 'ready' | 'purging' | 'deleted' | 'expired' | 'failed';

export interface TransferRow {
  id: string;
  public_id: string;
  upload_secret_hash: string;
  password_hash: string;
  status: TransferStatus;
  chunk_size: number;
  file_count: number;
  declared_bytes: number;
  reserved_bytes: number;
  stored_bytes: number;
  created_at: string;
  upload_deadline: string;
  expires_at: string;
  completed_at: string | null;
  last_unlocked_at: string | null;
  recipient_confirmed_at: string | null;
  deleted_at: string | null;
  delete_reason: string | null;
  failed_attempts: number;
  purge_attempts: number;
  client_fingerprint: string | null;
}

export interface FileRow {
  id: string;
  transfer_id: string;
  position: number;
  name: string;
  mime: string;
  size_bytes: number;
  chunk_count: number;
  sha256: string | null;
  status: 'pending' | 'uploaded' | 'verified' | 'deleted';
  verified_at: string | null;
  deleted_at: string | null;
}

export interface ChunkRow {
  id: number;
  file_id: string;
  transfer_id: string;
  idx: number;
  offset_bytes: number;
  size_bytes: number;
  object_path: string;
  sha256: string | null;
  status: 'pending' | 'stored' | 'verified' | 'deleted';
}

export interface CapacitySnapshot {
  maxBytes: number;
  reservedBytes: number;
  storedBytes: number;
  availableBytes: number;
  updatedAt?: string;
}

export const TABLES = {
  capacity: 'cliphub_capacity',
  transfers: 'cliphub_transfers',
  files: 'cliphub_files',
  chunks: 'cliphub_chunks',
  rateLimits: 'cliphub_rate_limits',
  events: 'cliphub_events',
} as const;
