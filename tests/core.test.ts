import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHUNK_SIZE,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_BYTES,
  availableBytes,
  chunkCount,
  formatBytes,
  isAcceptableImage,
  isAcceptableMedia,
  isAcceptableVideo,
  isImageFile,
  isValidPassword,
  normalizeMime,
  objectPathFor,
  planChunks,
  sanitizeFileName,
} from '../src/lib/config';
import { hashPassword, randomToken, safeEqual, sha256Hex, signGrant, verifyGrant, verifyPassword } from '../src/lib/crypto';

/* ------------------------------------------------------------ free-tier caps -- */

test('storage policy stays inside the Supabase Free allowance (1 GB)', () => {
  const GIB = 1024 * 1024 * 1024;
  assert.equal(MAX_TOTAL_BYTES, 900 * 1024 * 1024);
  assert.equal(MAX_UPLOAD_BYTES, 600 * 1024 * 1024);
  assert.ok(MAX_TOTAL_BYTES < GIB, 'the ledger ceiling must leave headroom under 1 GB');
  assert.ok(MAX_UPLOAD_BYTES < MAX_TOTAL_BYTES, 'one upload must never be able to fill the ledger');
  assert.equal(MAX_FILE_BYTES, MAX_UPLOAD_BYTES, 'a single file is capped at one upload');
});

test('even worst-case provider accounting of one full upload fits the 1 GB allowance', () => {
  const GIB = 1024 * 1024 * 1024;
  // Supabase reports storage size with overhead; assume it counts 1.5x the bytes
  // we actually stored. The largest allowed upload must still fit.
  assert.ok(MAX_UPLOAD_BYTES * 1.5 < GIB, 'one full upload plus 50% overhead must stay under 1 GB');
});

/* ------------------------------------------------------------- chunk maths -- */

test('planChunks: rejects empty input', () => {
  assert.deepEqual(planChunks(0), []);
  assert.deepEqual(planChunks(-5), []);
  assert.deepEqual(planChunks(Number.NaN), []);
});

test('planChunks: single byte', () => {
  assert.deepEqual(planChunks(1), [{ index: 0, offset: 0, size: 1 }]);
});

test('planChunks: exact and boundary sizes', () => {
  const exact = planChunks(CHUNK_SIZE);
  assert.equal(exact.length, 1);
  assert.equal(exact[0].size, CHUNK_SIZE);

  const plusOne = planChunks(CHUNK_SIZE + 1);
  assert.equal(plusOne.length, 2);
  assert.deepEqual(plusOne[1], { index: 1, offset: CHUNK_SIZE, size: 1 });
});

test('planChunks: a maximum-size single file is contiguous, gapless and covered', () => {
  const plan = planChunks(MAX_FILE_BYTES);
  assert.equal(plan.length, chunkCount(MAX_FILE_BYTES));
  let cursor = 0;
  for (const chunk of plan) {
    assert.equal(chunk.offset, cursor);
    assert.ok(chunk.size > 0);
    assert.ok(chunk.size <= CHUNK_SIZE, 'no chunk may exceed the object-size cap');
    cursor += chunk.size;
  }
  assert.equal(cursor, MAX_FILE_BYTES, 'chunks must reconstruct the file exactly');
});

test('planChunks: every chunk stays under the free-tier 50 MB object cap', () => {
  for (const size of [1, 1024, 40 * 1024 * 1024, 50 * 1024 * 1024 - 1, MAX_UPLOAD_BYTES]) {
    for (const chunk of planChunks(size)) {
      assert.ok(chunk.size <= 50 * 1000 * 1000, `chunk of ${chunk.size} bytes is too large`);
    }
  }
});

/* ----------------------------------------------------------------- capacity -- */

test('availableBytes never goes negative and accounts for reservations', () => {
  assert.equal(availableBytes({ maxBytes: 1000, reservedBytes: 0, storedBytes: 0 }), 1000);
  assert.equal(availableBytes({ maxBytes: 1000, reservedBytes: 400, storedBytes: 300 }), 300);
  assert.equal(availableBytes({ maxBytes: 1000, reservedBytes: 900, storedBytes: 900 }), 0);
});

test('formatBytes renders human sizes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(1024 * 1024), '1.00 MB');
  assert.equal(formatBytes(400 * 1024 * 1024, { precise: true }), '400.00 MB');
  assert.equal(formatBytes(900 * 1024 * 1024), '900 MB');
});

/* --------------------------------------------------------------- file names -- */

test('sanitizeFileName strips traversal and control characters', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), '-..-etc-passwd');
  const dotted = sanitizeFileName('../../../evil.mp4');
  assert.ok(!dotted.includes('/'), 'no path separators survive');
  assert.ok(!dotted.includes('\\'));
  assert.equal(sanitizeFileName('a\u0000b\u001fc.mov'), 'abc.mov');
  assert.equal(sanitizeFileName(''), 'clip.mp4');
  assert.equal(sanitizeFileName(null), 'clip.mp4');
  assert.equal(sanitizeFileName('   '), 'clip.mp4');
});

test('sanitizeFileName preserves unicode and iPhone-style names', () => {
  assert.equal(sanitizeFileName('रात का वीडियो.mp4'), 'रात का वीडियो.mp4');
  assert.equal(sanitizeFileName('IMG_4321.MOV'), 'IMG_4321.MOV');
  assert.equal(sanitizeFileName('IMG 0001 (1).HEVC'), 'IMG 0001 (1).HEVC');
  assert.ok(sanitizeFileName('x'.repeat(400)).length <= 180);
});

/* ------------------------------------------------------------- format rules -- */

test('accepts the formats an iPhone actually produces', () => {
  assert.ok(isAcceptableVideo({ name: 'IMG_0001.MOV', type: 'video/quicktime' }));
  assert.ok(isAcceptableVideo({ name: 'IMG_0002.MOV', type: '' }), 'iOS sometimes reports no MIME type');
  assert.ok(isAcceptableVideo({ name: 'IMG_0003.MOV', type: 'application/octet-stream' }));
  assert.ok(isAcceptableVideo({ name: 'hdr_clip.MP4', type: 'video/mp4' }));
  assert.ok(isAcceptableVideo({ name: 'clip.hevc', type: 'video/hevc' }));
  assert.ok(isAcceptableVideo({ name: 'screen.mkv', type: 'video/x-matroska' }));
});

test('isAcceptableVideo stays video-only (photos are checked separately)', () => {
  assert.ok(!isAcceptableVideo({ name: 'photo.jpg', type: 'image/jpeg' }));
  assert.ok(!isAcceptableVideo({ name: 'IMG_0001.HEIC', type: 'image/heic' }));
  assert.ok(!isAcceptableVideo({ name: 'notes.txt', type: 'text/plain' }));
  assert.ok(!isAcceptableVideo({ name: 'payload.html', type: 'text/html' }));
  assert.ok(!isAcceptableVideo({ name: 'noextension', type: 'video/mp4' }));
});

/* ------------------------------------------------------------ photo rules -- */

test('accepts the photo formats phones actually produce', () => {
  assert.ok(isAcceptableImage({ name: 'IMG_0001.HEIC', type: 'image/heic' }));
  assert.ok(isAcceptableImage({ name: 'IMG_0002.JPEG', type: 'image/jpeg' }));
  assert.ok(isAcceptableImage({ name: 'screenshot.PNG', type: 'image/png' }));
  assert.ok(isAcceptableImage({ name: 'sticker.webp', type: 'image/webp' }));
  assert.ok(isAcceptableImage({ name: 'anim.gif', type: 'image/gif' }));
  assert.ok(isAcceptableImage({ name: 'IMG_0003.HEIC', type: '' }), 'iOS sometimes reports no MIME type');
  assert.ok(isAcceptableImage({ name: 'IMG_0004.JPG', type: 'application/octet-stream' }));
});

test('rejects non-image files', () => {
  assert.ok(!isAcceptableImage({ name: 'clip.mov', type: 'video/quicktime' }));
  assert.ok(!isAcceptableImage({ name: 'notes.txt', type: 'text/plain' }));
  assert.ok(!isAcceptableImage({ name: 'payload.html', type: 'text/html' }));
  assert.ok(!isAcceptableImage({ name: 'noextension', type: 'image/jpeg' }));
});

test('isAcceptableMedia accepts videos and photos but nothing else', () => {
  assert.ok(isAcceptableMedia({ name: 'IMG_0001.MOV', type: 'video/quicktime' }));
  assert.ok(isAcceptableMedia({ name: 'IMG_0001.HEIC', type: 'image/heic' }));
  assert.ok(isAcceptableMedia({ name: 'holiday.JPG', type: '' }));
  assert.ok(!isAcceptableMedia({ name: 'notes.txt', type: 'text/plain' }));
  assert.ok(!isAcceptableMedia({ name: 'payload.html', type: 'text/html' }));
  assert.ok(!isAcceptableMedia({ name: 'archive.zip', type: 'application/zip' }));
  assert.ok(!isAcceptableMedia({ name: 'noextension', type: 'video/mp4' }));
});

test('isImageFile picks the photo icon for photos, even with a missing MIME type', () => {
  assert.ok(isImageFile({ name: 'IMG_0001.HEIC', type: 'image/heic' }));
  assert.ok(isImageFile({ name: 'holiday.jpg', type: '' }));
  assert.ok(!isImageFile({ name: 'clip.MOV', type: 'video/quicktime' }));
  assert.ok(!isImageFile({ name: 'clip.mov', type: '' }));
});

test('normalizeMime fills in missing types from the extension', () => {
  assert.equal(normalizeMime('', 'a.mov'), 'video/quicktime');
  assert.equal(normalizeMime('application/octet-stream', 'b.mp4'), 'video/mp4');
  assert.equal(normalizeMime('video/hevc', 'c.mov'), 'video/hevc');
  assert.equal(normalizeMime(undefined, 'd.unknown'), 'application/octet-stream');
  assert.equal(normalizeMime('', 'photo.jpg'), 'image/jpeg');
  assert.equal(normalizeMime('application/octet-stream', 'IMG_0001.HEIC'), 'image/heic');
  assert.equal(normalizeMime(undefined, 'screenshot.png'), 'image/png');
});

test('password policy', () => {
  assert.ok(!isValidPassword('12345'));
  assert.ok(isValidPassword('123456'));
  assert.ok(!isValidPassword('x'.repeat(129)));
  assert.ok(!isValidPassword(undefined));
  assert.ok(!isValidPassword(123456));
});

test('object paths are namespaced, padded and unique per chunk', () => {
  const path = objectPathFor('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 7);
  assert.equal(path, 't/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222/0007');
  const other = objectPathFor('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 8);
  assert.notEqual(path, other);
});

/* ---------------------------------------------------------------- passwords -- */

test('password hashing verifies the right password and rejects the wrong one', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
  assert.ok(await verifyPassword('correct horse battery staple', hash));
  assert.ok(!(await verifyPassword('correct horse battery stapl', hash)));
  assert.ok(!(await verifyPassword('', hash)));
  assert.ok(!(await verifyPassword('correct horse battery staple', 'not-a-hash')));
  assert.ok(!(await verifyPassword('correct horse battery staple', 'scrypt$x$y$z$a$b')));
});

test('password hashing is salted (same password, different hashes)', async () => {
  const a = await hashPassword('same-password');
  const b = await hashPassword('same-password');
  assert.notEqual(a, b);
  assert.ok(await verifyPassword('same-password', a));
  assert.ok(await verifyPassword('same-password', b));
});

test('password hashing normalises unicode consistently', async () => {
  const composed = 'pässwörd-😀';
  const decomposed = composed.normalize('NFD');
  const hash = await hashPassword(composed);
  assert.ok(await verifyPassword(decomposed, hash), 'NFD/NFC differences must not lock a user out');
});

/* ------------------------------------------------------------------- grants -- */

const SECRET = 'test-secret-value-for-grants-0123456789';

test('grant round-trips and carries the transfer scope', () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signGrant({ t: 'transferA', iat: now, exp: now + 600, n: 'nonce', p: 'download' }, SECRET);
  const payload = verifyGrant(token, SECRET);
  assert.ok(payload);
  assert.equal(payload!.t, 'transferA');
  assert.equal(payload!.p, 'download');
});

test('expired grants are rejected', () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signGrant({ t: 'transferA', iat: now - 3600, exp: now - 1, n: 'n', p: 'download' }, SECRET);
  assert.equal(verifyGrant(token, SECRET), null);
});

test('tampered grants are rejected', () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signGrant({ t: 'transferA', iat: now, exp: now + 600, n: 'n', p: 'download' }, SECRET);
  const [version, body, signature] = token.split('.');
  const forgedBody = Buffer.from(
    JSON.stringify({ t: 'transferB', iat: now, exp: now + 600, n: 'n', p: 'download' }),
  ).toString('base64url');
  assert.equal(verifyGrant(`${version}.${forgedBody}.${signature}`, SECRET), null, 'payload swap must fail');
  assert.equal(verifyGrant(`${version}.${body}.${signature.slice(0, -2)}zz`, SECRET), null, 'signature change must fail');
  assert.equal(verifyGrant(token, 'a-different-secret'), null, 'wrong secret must fail');
  assert.equal(verifyGrant('garbage', SECRET), null);
  assert.equal(verifyGrant('', SECRET), null);
  assert.equal(verifyGrant(null, SECRET), null);
  assert.equal(verifyGrant(`v2.${body}.${signature}`, SECRET), null, 'unknown version must fail');
});

test('safeEqual is length-safe and value-correct', () => {
  assert.ok(safeEqual('abc', 'abc'));
  assert.ok(!safeEqual('abc', 'abd'));
  assert.ok(!safeEqual('abc', 'abcd'));
  assert.ok(!safeEqual('', 'a'));
});

test('tokens are high entropy and URL-safe', () => {
  const tokens = new Set<string>();
  for (let index = 0; index < 200; index += 1) tokens.add(randomToken(24));
  assert.equal(tokens.size, 200);
  for (const token of tokens) {
    assert.match(token, /^[A-Za-z0-9_-]+$/);
    assert.ok(token.length >= 30, 'at least 180 bits of base64url entropy');
  }
});

test('sha256Hex matches a known digest', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
