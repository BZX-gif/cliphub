import { json } from '@/lib/http';
import { getCapacity } from '@/lib/transfers';
import { serverEnv } from '@/lib/env';
import { BUCKET } from '@/lib/config';
import { getObjectInfo } from '@/lib/storage';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Lightweight probe: is the database ledger reachable and is object storage
 *  answering? Deliberately returns no sensitive values. */
export async function GET() {
  const checks: Record<string, { ok: boolean; detail?: string }> = {};
  let capacity = null;

  if (!serverEnv.isConfigured) {
    return json({ ok: false, configured: false, checks: { config: { ok: false } } }, { status: 503 });
  }

  try {
    capacity = await getCapacity();
    checks.database = { ok: true };
  } catch (error) {
    checks.database = { ok: false, detail: (error as Error).message.slice(0, 120) };
  }

  try {
    const info = await getObjectInfo('health/probe-does-not-exist');
    checks.storage = { ok: true, detail: info.exists ? 'unexpected_object' : 'reachable' };
  } catch (error) {
    checks.storage = { ok: false, detail: (error as Error).message.slice(0, 120) };
  }

  const ok = Object.values(checks).every((check) => check.ok);
  return json({ ok, configured: true, bucket: BUCKET, capacity, checks }, { status: ok ? 200 : 503 });
}
