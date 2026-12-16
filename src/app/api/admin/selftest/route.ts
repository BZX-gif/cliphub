import { createHash, randomUUID } from 'node:crypto';
import { json } from '@/lib/http';
import { serverEnv } from '@/lib/env';
import { safeEqual } from '@/lib/crypto';
import {
  BUCKET,
  CHUNK_SIZE,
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
  unlockTransfer,
} from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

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
      body: payload,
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
      body: payload,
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
  const steps = mode === 'lifecycle' ? await lifecycleTest() : await storageTest();
  const ok = steps.every((step) => step.ok);
  return json(
    {
      ok,
      mode,
      bucket: BUCKET,
      chunkSize: CHUNK_SIZE,
      capacity: await getCapacity().catch(() => null),
      steps,
    },
    { status: ok ? 200 : 500 },
  );
}

export async function GET(request: Request) {
  return POST(request);
}
