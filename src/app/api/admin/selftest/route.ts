import { createHash, randomUUID } from 'node:crypto';
import { json } from '@/lib/http';
import { serverEnv } from '@/lib/env';
import { safeEqual } from '@/lib/crypto';
import {
  BUCKET,
  CHUNK_SIZE,
  MAX_FILE_BYTES,
  availableBytes,
} from '@/lib/config';
import {
  createSignedDownloadUrl,
  createSignedUploadUrl,
  deleteObjects,
  getObjectInfo,
} from '@/lib/storage';
import {
  confirmDownload,
  createTransfer,
  finalizeUpload,
  getCapacity,
  getManifest,
  issueUploadUrls,
  ownerDelete,
  runCleanup,
  unlockTransfer,
} from '@/lib/transfers';
import { TABLES, select, selectOne, update } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

interface Step {
  name: string;
  ok: boolean;
  detail?: unknown;
}

function authorised(request: Request): boolean {
  const expected = serverEnv.cleanupSecret;
  if (!expected) return false;
  const header = request.headers.get('authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const query = new URL(request.url).searchParams.get('secret') ?? '';
  const custom = request.headers.get('x-clipbridge-cleanup') ?? '';
  return safeEqual(bearer, expected) || safeEqual(query, expected) || safeEqual(custom, expected);
}

function sha256(buffer: ArrayBuffer | Buffer): string {
  return createHash('sha256').update(Buffer.from(buffer as ArrayBuffer)).digest('hex');
}

/** Real, destructive-but-self-cleaning verification of the object store:
 *  signed upload → HEAD → signed download → byte comparison → range read →
 *  deletion → absence check. Used by the deployment test suite. */
async function storageTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const objectPath = `selftest/${randomUUID()}/probe.bin`;
  const payload = Buffer.alloc(262_144);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 37 + 11) % 256;
  const expected = sha256(payload);

  try {
    const uploadUrl = await createSignedUploadUrl(objectPath);
    steps.push({ name: 'signed_upload_url', ok: true });

    const put = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
        Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''}`,
        'content-type': 'application/octet-stream',
        'x-upsert': 'true',
      },
      body: new Uint8Array(payload),
    });
    steps.push({ name: 'direct_upload', ok: put.ok, detail: put.ok ? undefined : `status ${put.status}: ${(await put.text()).slice(0, 200)}` });

    const head = await getObjectInfo(objectPath);
    steps.push({
      name: 'object_exists_with_exact_size',
      ok: head.exists && head.size === payload.length,
      detail: { exists: head.exists, size: head.size, expected: payload.length },
    });

    const downloadUrl = await createSignedDownloadUrl(objectPath, 120);
    const get = await fetch(downloadUrl);
    const bytes = Buffer.from(await get.arrayBuffer());
    steps.push({
      name: 'signed_download_byte_identical',
      ok: get.ok && bytes.length === payload.length && sha256(bytes) === expected,
      detail: { status: get.status, received: bytes.length, sha256Match: sha256(bytes) === expected },
    });

    const rangeRes = await fetch(downloadUrl, { headers: { Range: 'bytes=1000-1099' } });
    const rangeBytes = Buffer.from(await rangeRes.arrayBuffer());
    const expectedRange = payload.subarray(1000, 1100);
    steps.push({
      name: 'range_request_matches_slice',
      ok: rangeRes.status === 206 && Buffer.compare(rangeBytes, expectedRange) === 0,
      detail: { status: rangeRes.status, bytes: rangeBytes.length },
    });

    const deletion = await deleteObjects([objectPath]);
    steps.push({ name: 'delete_confirmed', ok: deletion.failed.length === 0 && deletion.deleted.length === 1 });

    const after = await getObjectInfo(objectPath);
    steps.push({ name: 'object_gone_after_delete', ok: after.exists === false });
  } catch (error) {
    steps.push({ name: 'storage_test_exception', ok: false, detail: (error as Error).message });
  } finally {
    await deleteObjects([objectPath]).catch(() => undefined);
  }

  return steps;
}

/** Full transfer lifecycle against the real provider, using only public
 *  server APIs. Leaves the ledger exactly as it found it. */
async function lifecycleTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const before = await getCapacity();
  const password = 'selftest-password-123';
  const payload = Buffer.alloc(4096);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 91 + 7) % 256;
  const fileDigest = sha256(payload);
  let publicId = '';
  let uploadToken = '';
  let grant = '';

  try {
    const created = await createTransfer({
      files: [{ name: 'clipbridge-selftest.mov', size: payload.length, type: 'video/quicktime' }],
      password,
      ip: 'selftest-lifecycle',
      userAgent: 'clipbridge-selftest',
    });
    publicId = created.publicId;
    uploadToken = created.uploadToken;
    steps.push({
      name: 'transfer_created_with_reservation',
      ok: created.files.length === 1 && created.capacity.reservedBytes >= payload.length,
      detail: { publicId, chunkSize: created.chunkSize },
    });

    const urls = await issueUploadUrls(publicId, created.uploadToken, { fileId: created.files[0].id, fromChunk: 0, toChunk: 0 });
    steps.push({ name: 'signed_upload_urls_issued', ok: urls.urls.length === 1 });

    const put = await fetch(urls.urls[0].url, {
      method: 'PUT',
      headers: {
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
        Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''}`,
        'content-type': 'application/octet-stream',
        'x-upsert': 'true',
      },
      body: new Uint8Array(payload),
    });
    steps.push({ name: 'chunk_uploaded_directly', ok: put.ok, detail: put.ok ? undefined : `status ${put.status}` });

    const finalized = await finalizeUpload(publicId, created.uploadToken, [
      {
        fileId: created.files[0].id,
        sha256: fileDigest,
        size: payload.length,
        chunks: [{ index: 0, sha256: fileDigest }],
      },
    ]);
    steps.push({
      name: 'finalize_verified_object_size',
      ok: finalized.status === 'ready' && finalized.totalBytes === payload.length,
    });

    const wrongPassword = await unlockTransfer(publicId, 'definitely-wrong', 'selftest-lifecycle').then(
      () => false,
      () => true,
    );
    steps.push({ name: 'incorrect_password_rejected', ok: wrongPassword });

    const unlocked = await unlockTransfer(publicId, password, 'selftest-lifecycle');
    grant = unlocked.grant;
    steps.push({ name: 'correct_password_unlocks', ok: unlocked.files.length === 1 });

    const manifest = await getManifest(publicId, grant, 'selftest-lifecycle', unlocked.files[0].id);
    const chunkUrl = manifest.files[0]?.chunks[0]?.url;
    steps.push({ name: 'manifest_returns_signed_chunk_urls', ok: Boolean(chunkUrl) });

    if (chunkUrl) {
      const download = await fetch(chunkUrl);
      const received = Buffer.from(await download.arrayBuffer());
      steps.push({
        name: 'downloaded_bytes_identical_to_upload',
        ok: download.ok && Buffer.compare(received, payload) === 0,
        detail: { sha256Match: sha256(received) === fileDigest },
      });
    }

    const confirmed = await confirmDownload(publicId, grant, [unlocked.files[0].id]);
    steps.push({
      name: 'recipient_confirmation_deletes_transfer',
      ok: confirmed.transferDeleted && confirmed.deletedFiles.length === 1,
    });

    const after = await getCapacity();
    steps.push({
      name: 'capacity_released_to_baseline',
      ok: availableBytes(after) === availableBytes(before) && after.storedBytes === before.storedBytes,
      detail: { before, after },
    });
  } catch (error) {
    steps.push({ name: 'lifecycle_exception', ok: false, detail: (error as Error).message });
  } finally {
    // Never leave a test transfer behind: it would hold capacity for 12 hours.
    if (publicId && uploadToken) {
      try {
        const { ownerDelete } = await import('@/lib/transfers');
        await ownerDelete(publicId, uploadToken);
      } catch {
        /* ignore cleanup failures in the test harness */
      }
    }
  }

  return steps;
}

export async function POST(request: Request) {
  if (!authorised(request)) return json({ error: { code: 'unauthorized', message: 'Secret required.' } }, { status: 401 });
  const mode = new URL(request.url).searchParams.get('mode') ?? 'storage';
  const run = MODES[mode];
  if (!run) {
    return json({ error: { code: 'bad_request', message: `Unknown mode. Use: ${Object.keys(MODES).join(', ')}` } }, { status: 400 });
  }
  const startedAt = Date.now();
  const steps = await run();
  const ok = steps.every((step) => step.ok);
  return json(
    {
      ok,
      mode,
      bucket: BUCKET,
      chunkSize: CHUNK_SIZE,
      durationMs: Date.now() - startedAt,
      capacity: await getCapacity().catch(() => null),
      steps,
    },
    { status: ok ? 200 : 500 },
  );
}

export async function GET(request: Request) {
  return POST(request);
}

/* --------------------------------------------------------------------------
 * Additional modes used by the deployment test suite. Each one exercises the
 * real HTTP/provider path and cleans up after itself.
 * ------------------------------------------------------------------------ */

async function putBytes(url: string, body: Buffer): Promise<boolean> {
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
      Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''}`,
      'content-type': 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: new Uint8Array(body),
  });
  return response.ok;
}

/** Unauthenticated lookups, tampered grants, cross-transfer confirmation and
 *  brute-force throttling. */
async function guardsTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const password = 'guards-password-123';
  const payload = Buffer.alloc(2048, 7);
  const created: Array<{ publicId: string; uploadToken: string; fileId: string; grant?: string }> = [];

  const seed = async (ip: string) => {
    const transfer = await createTransfer({
      files: [{ name: 'guards.mov', size: payload.length, type: 'video/quicktime' }],
      password,
      ip,
      userAgent: 'clipbridge-selftest',
    });
    const urls = await issueUploadUrls(transfer.publicId, transfer.uploadToken, { fileId: transfer.files[0].id });
    await putBytes(urls.urls[0].url, payload);
    await finalizeUpload(transfer.publicId, transfer.uploadToken, [
      { fileId: transfer.files[0].id, size: payload.length, chunks: [{ index: 0, sha256: sha256(payload) }] },
    ]);
    return { publicId: transfer.publicId, uploadToken: transfer.uploadToken, fileId: transfer.files[0].id };
  };

  try {
    const a = await seed('selftest-guards-a');
    const b = await seed('selftest-guards-b');
    created.push(a, b);

    // 1. Owner actions require the bearer token
    const wrongToken = await ownerDelete(a.publicId, 'not-the-real-token').then(
      () => false,
      () => true,
    );
    steps.push({ name: 'owner_delete_requires_valid_token', ok: wrongToken });

    // 2. A grant for transfer A cannot touch transfer B
    const unlockedA = await unlockTransfer(a.publicId, password, 'selftest-guards-a');
    const crossConfirm = await confirmDownload(b.publicId, unlockedA.grant, [b.fileId]).then(
      () => false,
      () => true,
    );
    steps.push({ name: 'cross_transfer_confirmation_rejected', ok: crossConfirm });

    // 3. A grant scoped to A cannot mint manifests for B
    const crossManifest = await getManifest(b.publicId, unlockedA.grant, 'selftest-guards-a').then(
      () => false,
      () => true,
    );
    steps.push({ name: 'cross_transfer_manifest_rejected', ok: crossManifest });

    // 4. Tampered grant signature must fail
    const tampered = `${unlockedA.grant.slice(0, -3)}abc`;
    const tamperedRejected = await getManifest(a.publicId, tampered, 'selftest-guards-a').then(
      () => false,
      () => true,
    );
    steps.push({ name: 'tampered_grant_rejected', ok: tamperedRejected });

    // 5. Unknown transfer ids leak nothing useful
    const unknown = await unlockTransfer('doesNotExist_'.repeat(2), password, 'selftest-guards-a').then(
      () => false,
      () => true,
    );
    steps.push({ name: 'unknown_transfer_unlock_rejected', ok: unknown });

    // 6. Brute force is throttled (per-transfer limit is 25 per 10 minutes)
    let throttled = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        await unlockTransfer(a.publicId, `wrong-${attempt}`, `selftest-guards-brute`);
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 429) {
          throttled = true;
          break;
        }
      }
    }
    steps.push({ name: 'brute_force_password_throttled', ok: throttled });

    // 7. Upload URLs are refused without the correct token
    const uploadGuard = await issueUploadUrls(a.publicId, 'wrong-token-entirely', { fileId: a.fileId }).then(
      () => false,
      () => true,
    );
    steps.push({ name: 'upload_urls_require_owner_token', ok: uploadGuard });
  } catch (error) {
    steps.push({ name: 'guards_exception', ok: false, detail: (error as Error).message });
  } finally {
    for (const transfer of created) {
      await ownerDelete(transfer.publicId, transfer.uploadToken).catch(() => undefined);
    }
  }

  return steps;
}

/** Two uploads racing for the remaining space: exactly one may win. */
async function concurrencyTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const before = await getCapacity();
  // Each attempt asks for just over half of what is free, so at most one can
  // fit — independent of the configured ceiling.
  const half = Math.min(MAX_FILE_BYTES, Math.floor(before.availableBytes / 2) + 1024 * 1024);
  const attempts: Array<Promise<{ ok: boolean; status?: number; publicId?: string; uploadToken?: string }>> = [];

  for (let index = 0; index < 2; index += 1) {
    attempts.push(
      createTransfer({
        files: [{ name: `race-${index}.mp4`, size: half, type: 'video/mp4' }],
        password: 'concurrency-123',
        ip: `selftest-race-${index}`,
        userAgent: 'clipbridge-selftest',
      })
        .then((result) => ({ ok: true, publicId: result.publicId, uploadToken: result.uploadToken }))
        .catch((error) => ({ ok: false, status: (error as { status?: number }).status })),
    );
  }

  const results = await Promise.all(attempts);
  const winners = results.filter((result) => result.ok);
  const rejected = results.filter((result) => !result.ok);

  steps.push({
    name: 'exactly_one_concurrent_reservation_wins',
    ok: winners.length === 1 && rejected.length === 1 && rejected[0].status === 507,
    detail: {
      reservationBytes: half,
      winners: winners.length,
      rejected: rejected.map((result) => result.status),
    },
  });

  for (const winner of winners) {
    if (winner.publicId && winner.uploadToken) {
      const outcome = await ownerDelete(winner.publicId, winner.uploadToken).catch(() => null);
      steps.push({ name: 'race_winner_reservation_released', ok: Boolean(outcome?.ok) });
    }
  }

  const after = await getCapacity();
  steps.push({ name: 'capacity_back_to_zero_reserved', ok: after.reservedBytes === 0, detail: after });
  return steps;
}

/** Fill the ledger to the ceiling, prove the next request is refused, release. */
async function capacityTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const before = await getCapacity();
  const held: Array<{ publicId: string; uploadToken: string }> = [];

  try {
    // The ceiling is much larger than one file may be, so fill it in pieces.
    // Each piece asks for everything that is free minus ~1 MB, capped at the
    // per-file limit, until less than 3 MB remains.
    let snapshot = before;
    for (let index = 0; index < 12 && snapshot.availableBytes >= 3 * 1024 * 1024; index += 1) {
      const size = Math.min(MAX_FILE_BYTES, snapshot.availableBytes - 1024 * 1024);
      const filler = await createTransfer({
        files: [{ name: `filler-${index}.mov`, size, type: 'video/quicktime' }],
        password: 'capacity-123',
        ip: `selftest-capacity-filler-${index}`,
        userAgent: 'clipbridge-selftest',
      });
      held.push({ publicId: filler.publicId, uploadToken: filler.uploadToken });
      snapshot = filler.capacity;
    }
    steps.push({
      name: 'ledger_filled_near_ceiling',
      ok: snapshot.availableBytes < 3 * 1024 * 1024,
      detail: { pieces: held.length, capacity: snapshot },
    });

    const overflow = await createTransfer({
      files: [{ name: 'overflow.mov', size: 5 * 1024 * 1024, type: 'video/quicktime' }],
      password: 'capacity-123',
      ip: 'selftest-capacity-overflow',
      userAgent: 'clipbridge-selftest',
    }).then(
      () => null,
      (error) => error,
    );
    steps.push({
      name: 'upload_beyond_ceiling_rejected',
      ok: overflow !== null && (overflow as { status?: number }).status === 507,
      detail: { status: (overflow as { status?: number } | null)?.status ?? 'accepted' },
    });

    const single = await createTransfer({
      files: [{ name: 'too-big.mov', size: MAX_FILE_BYTES + 1, type: 'video/quicktime' }],
      password: 'capacity-123',
      ip: 'selftest-capacity-single',
      userAgent: 'clipbridge-selftest',
    }).then(
      () => null,
      (error) => error,
    );
    steps.push({
      name: 'file_over_upload_cap_rejected',
      ok: single !== null && (single as { status?: number }).status === 413,
      detail: { status: (single as { status?: number } | null)?.status ?? 'accepted' },
    });
  } catch (error) {
    steps.push({ name: 'capacity_exception', ok: false, detail: (error as Error).message });
  } finally {
    for (const transfer of held) {
      await ownerDelete(transfer.publicId, transfer.uploadToken).catch(() => undefined);
    }
  }

  const after = await getCapacity();
  steps.push({
    name: 'ceiling_released_after_abort',
    ok: after.availableBytes === before.availableBytes,
    detail: { before: before.availableBytes, after: after.availableBytes },
  });
  return steps;
}

/** Backdate a live transfer, run the scheduled sweep, prove the objects are
 *  gone and the bytes came back to the ledger. */
async function expiryTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const before = await getCapacity();
  const payload = Buffer.alloc(1024, 3);
  let created: { publicId: string; uploadToken: string; transferId?: string; fileId?: string } | null = null;

  try {
    const transfer = await createTransfer({
      files: [{ name: 'expiring.mov', size: payload.length, type: 'video/quicktime' }],
      password: 'expiry-123',
      ip: 'selftest-expiry',
      userAgent: 'clipbridge-selftest',
    });
    created = { publicId: transfer.publicId, uploadToken: transfer.uploadToken, fileId: transfer.files[0].id };
    const urls = await issueUploadUrls(transfer.publicId, transfer.uploadToken, { fileId: transfer.files[0].id });
    await putBytes(urls.urls[0].url, payload);
    await finalizeUpload(transfer.publicId, transfer.uploadToken, [
      { fileId: transfer.files[0].id, size: payload.length, chunks: [{ index: 0, sha256: sha256(payload) }] },
    ]);

    const transferRow = await selectOne<{ id: string }>(TABLES.transfers, `public_id=eq.${transfer.publicId}&select=id`);
    const chunks = await select<{ object_path: string }>(TABLES.chunks, `transfer_id=eq.${transferRow!.id}&select=object_path`);
    const objectPath = chunks[0]!.object_path;

    const stored = await getCapacity();
    steps.push({ name: 'live_transfer_counts_towards_capacity', ok: stored.storedBytes >= payload.length, detail: stored });

    // backdate: created_at 13 h ago, expires_at 1 h ago (satisfies the check constraint)
    await update(
      TABLES.transfers,
      `public_id=eq.${transfer.publicId}`,
      {
        created_at: new Date(Date.now() - 13 * 3600 * 1000).toISOString(),
        expires_at: new Date(Date.now() - 3600 * 1000).toISOString(),
      },
    );

    const expiredUnlock = await unlockTransfer(transfer.publicId, 'expiry-123', 'selftest-expiry').then(
      () => false,
      (error) => (error as { status?: number }).status === 410,
    );
    steps.push({ name: 'expired_transfer_refuses_unlock', ok: expiredUnlock });

    const sweep = await runCleanup(10);
    steps.push({
      name: 'scheduled_sweep_claimed_expired_transfer',
      ok: sweep.purged.some((outcome) => outcome.publicId === transfer.publicId && outcome.ok),
      detail: { claimed: sweep.claimed, purged: sweep.purged.length },
    });

    const gone = await getObjectInfo(objectPath);
    steps.push({ name: 'expired_objects_deleted_from_storage', ok: gone.exists === false });

    const after = await getCapacity();
    steps.push({
      name: 'capacity_recycled_after_expiry',
      // The sweep also reclaims anything else that expired meanwhile, so the
      // honest assertion is "space never shrinks and the stored bytes drop".
      // `before` is the baseline captured before the test transfer existed, so the
      // invariant is: nothing was lost, nothing stayed reserved, and the ledger is
      // back to where it started (a sweep may also reclaim older leftovers, which
      // can only push availableBytes up).
      ok:
        after.availableBytes >= before.availableBytes &&
        after.reservedBytes === 0 &&
        after.storedBytes <= before.storedBytes,
      detail: {
        beforeAvailable: before.availableBytes,
        afterAvailable: after.availableBytes,
        beforeStored: before.storedBytes,
        afterStored: after.storedBytes,
        afterReserved: after.reservedBytes,
      },
    });

    const metadata = await selectOne<{ status: string; stored_bytes: number }>(
      TABLES.transfers,
      `public_id=eq.${transfer.publicId}&select=status,stored_bytes`,
    );
    steps.push({
      name: 'metadata_marked_deleted',
      ok: metadata?.status === 'deleted' && Number(metadata?.stored_bytes) === 0,
      detail: metadata,
    });
    created = null; // already deleted by the sweep
  } catch (error) {
    steps.push({ name: 'expiry_exception', ok: false, detail: (error as Error).message });
  } finally {
    if (created) await ownerDelete(created.publicId, created.uploadToken).catch(() => undefined);
  }

  return steps;
}

/** A truncated segment must never be promoted to a downloadable transfer. */
async function mismatchTest(): Promise<Step[]> {
  const steps: Step[] = [];
  const payload = Buffer.alloc(4096, 11);
  let created: { publicId: string; uploadToken: string } | null = null;

  try {
    const transfer = await createTransfer({
      files: [{ name: 'truncated.mov', size: payload.length, type: 'video/quicktime' }],
      password: 'mismatch-123',
      ip: 'selftest-mismatch',
      userAgent: 'clipbridge-selftest',
    });
    created = { publicId: transfer.publicId, uploadToken: transfer.uploadToken };
    const urls = await issueUploadUrls(transfer.publicId, transfer.uploadToken, { fileId: transfer.files[0].id });

    // deliberately short upload: 100 bytes instead of 4096
    await putBytes(urls.urls[0].url, payload.subarray(0, 100));

    const finalized = await finalizeUpload(transfer.publicId, transfer.uploadToken, [
      { fileId: transfer.files[0].id, size: payload.length, chunks: [{ index: 0, sha256: sha256(payload.subarray(0, 100)) }] },
    ]).then(
      () => null,
      (error) => error as { status?: number; details?: { missing?: Array<{ reason: string }> } },
    );

    steps.push({
      name: 'truncated_segment_blocks_finalize',
      ok: finalized !== null && finalized.status === 409,
      detail: finalized?.details?.missing ?? null,
    });

    const stillUploading = await selectOne<{ status: string }>(
      TABLES.transfers,
      `public_id=eq.${transfer.publicId}&select=status`,
    );
    steps.push({ name: 'failed_upload_stays_unpublished', ok: stillUploading?.status === 'uploading', detail: stillUploading });

    // resuming with the full payload must succeed. Signed upload URLs are
    // single-use, so the client asks for a fresh one before retrying —
    // mirror that here.
    const freshUrls = await issueUploadUrls(transfer.publicId, transfer.uploadToken, { fileId: transfer.files[0].id });
    const resumedPut = await putBytes(freshUrls.urls[0].url, payload);
    steps.push({ name: 'resume_reissues_signed_upload_url', ok: resumedPut });
    const retried = await finalizeUpload(transfer.publicId, transfer.uploadToken, [
      { fileId: transfer.files[0].id, size: payload.length, chunks: [{ index: 0, sha256: sha256(payload) }] },
    ]).then(
      () => true,
      () => false,
    );
    steps.push({ name: 'resume_after_failed_upload_succeeds', ok: retried });
  } catch (error) {
    steps.push({ name: 'mismatch_exception', ok: false, detail: (error as Error).message });
  } finally {
    if (created) await ownerDelete(created.publicId, created.uploadToken).catch(() => undefined);
  }

  return steps;
}

const MODES: Record<string, () => Promise<Step[]>> = {
  storage: storageTest,
  lifecycle: lifecycleTest,
  guards: guardsTest,
  concurrency: concurrencyTest,
  capacity: capacityTest,
  expiry: expiryTest,
  mismatch: mismatchTest,
};

