'use client';

export interface ApiErrorShape {
  code: string;
  message: string;
  details?: Record<string, unknown> | null;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown> | null;

  constructor(status: number, error: ApiErrorShape) {
    super(error.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = error.code;
    this.details = error.details ?? null;
  }
}

async function parse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function api<T>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const { json, headers, ...rest } = init;
  const response = await fetch(path, {
    ...rest,
    method: init.method ?? (json !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers as Record<string, string> | undefined),
    },
    body: json !== undefined ? JSON.stringify(json) : init.body,
    cache: 'no-store',
  });

  const payload = (await parse(response)) as { error?: ApiErrorShape } & Record<string, unknown> | null;

  if (!response.ok) {
    const error = payload?.error ?? {
      code: `http_${response.status}`,
      message: response.status === 0 ? 'Network error' : `Request failed (${response.status})`,
    };
    throw new ApiError(response.status, {
      code: error.code ?? 'unknown',
      message: error.message ?? 'Request failed.',
      details: (error.details ?? null) as Record<string, unknown> | null,
    });
  }

  return payload as T;
}

/* ------------------------------------------------------------ local storage */

const GRANT_PREFIX = 'clipbridge.grant.';
const OWNER_PREFIX = 'clipbridge.owner.';

export function saveGrant(publicId: string, grant: string): void {
  try {
    sessionStorage.setItem(`${GRANT_PREFIX}${publicId}`, grant);
  } catch {
    /* private mode */
  }
}

export function readGrant(publicId: string): string | null {
  try {
    return sessionStorage.getItem(`${GRANT_PREFIX}${publicId}`);
  } catch {
    return null;
  }
}

export function clearGrant(publicId: string): void {
  try {
    sessionStorage.removeItem(`${GRANT_PREFIX}${publicId}`);
  } catch {
    /* ignore */
  }
}

export interface OwnerRecord {
  uploadToken: string;
  password: string;
  publicId: string;
  expiresAt: string;
  createdAt: string;
}

export function saveOwner(record: OwnerRecord): void {
  try {
    sessionStorage.setItem(`${OWNER_PREFIX}${record.publicId}`, JSON.stringify(record));
  } catch {
    /* ignore */
  }
}

export function readOwner(publicId: string): OwnerRecord | null {
  try {
    const raw = sessionStorage.getItem(`${OWNER_PREFIX}${publicId}`);
    if (!raw) return null;
    return JSON.parse(raw) as OwnerRecord;
  } catch {
    return null;
  }
}

export function forgetOwner(publicId: string): void {
  try {
    sessionStorage.removeItem(`${OWNER_PREFIX}${publicId}`);
  } catch {
    /* ignore */
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
