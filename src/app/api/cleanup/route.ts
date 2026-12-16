import { errorResponse, json } from '@/lib/http';
import { runCleanup } from '@/lib/transfers';
import { serverEnv } from '@/lib/env';
import { safeEqual } from '@/lib/crypto';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function authorised(request: Request): boolean {
  const expected = serverEnv.cleanupSecret;
  if (!expected) return false;
  const header = request.headers.get('authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const custom = request.headers.get('x-clipbridge-cleanup') ?? '';
  const url = new URL(request.url);
  const query = url.searchParams.get('secret') ?? '';
  return safeEqual(bearer, expected) || safeEqual(custom, expected) || safeEqual(query, expected);
}

async function handle(request: Request) {
  try {
    if (!authorised(request)) throw new AppError('unauthorized', 'Cleanup requires a valid secret.', 401);
    const limit = Number(new URL(request.url).searchParams.get('limit') ?? 25);
    const summary = await runCleanup(Number.isFinite(limit) ? limit : 25);
    return json({ ok: true, ...summary });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Scheduled sweep: expires transfers past 12 h, abandons stale uploads and
 *  releases their reservations. Called by pg_cron (free) and Vercel cron. */
export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
