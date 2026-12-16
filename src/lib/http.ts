import { NextResponse } from 'next/server';
import { AppError } from './errors';
import { DbError } from './db';
import { StorageError } from './storage';
import { MissingConfigError } from './env';

export function clientIp(request: Request): string {
  const headers = request.headers;
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return headers.get('x-real-ip') || headers.get('cf-connecting-ip') || '0.0.0.0';
}

export function json(body: unknown, init: ResponseInit = {}): NextResponse {
  return NextResponse.json(body, {
    ...init,
    headers: {
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return json({ error: { code: error.code, message: error.message, details: error.details ?? null } }, { status: error.status });
  }
  if (error instanceof MissingConfigError) {
    return json(
      {
        error: {
          code: 'not_configured',
          message: `ClipBridge is missing configuration: ${error.variable}`,
          details: null,
        },
      },
      { status: 503 },
    );
  }
  if (error instanceof DbError) {
    const status = error.status === 503 ? 503 : 500;
    return json(
      { error: { code: 'database_error', message: 'The transfer database is unavailable right now.', details: null } },
      { status },
    );
  }
  if (error instanceof StorageError) {
    const status = error.status === 503 ? 503 : 502;
    return json(
      { error: { code: 'storage_error', message: 'Object storage is unavailable right now.', details: null } },
      { status },
    );
  }
  console.error('[clipbridge] unhandled error', error);
  return json({ error: { code: 'server_error', message: 'Unexpected error. Please try again.', details: null } }, { status: 500 });
}

export async function readJson<T = Record<string, unknown>>(request: Request, maxBytes = 256 * 1024): Promise<T> {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > maxBytes) throw new AppError('payload_too_large', 'Request body is too large.', 413);
  const text = await request.text();
  if (text.length > maxBytes) throw new AppError('payload_too_large', 'Request body is too large.', 413);
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AppError('invalid_json', 'Request body must be valid JSON.', 400);
  }
}
