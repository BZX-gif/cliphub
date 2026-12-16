"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const config_1 = require("../src/lib/config");
const crypto_1 = require("../src/lib/crypto");
/* ------------------------------------------------------------- chunk maths -- */
(0, node_test_1.default)('planChunks: rejects empty input', () => {
    strict_1.default.deepEqual((0, config_1.planChunks)(0), []);
    strict_1.default.deepEqual((0, config_1.planChunks)(-5), []);
    strict_1.default.deepEqual((0, config_1.planChunks)(Number.NaN), []);
});
(0, node_test_1.default)('planChunks: single byte', () => {
    strict_1.default.deepEqual((0, config_1.planChunks)(1), [{ index: 0, offset: 0, size: 1 }]);
});
(0, node_test_1.default)('planChunks: exact and boundary sizes', () => {
    const exact = (0, config_1.planChunks)(config_1.CHUNK_SIZE);
    strict_1.default.equal(exact.length, 1);
    strict_1.default.equal(exact[0].size, config_1.CHUNK_SIZE);
    const plusOne = (0, config_1.planChunks)(config_1.CHUNK_SIZE + 1);
    strict_1.default.equal(plusOne.length, 2);
    strict_1.default.deepEqual(plusOne[1], { index: 1, offset: config_1.CHUNK_SIZE, size: 1 });
});
(0, node_test_1.default)('planChunks: a full 400 MB transfer is contiguous, gapless and covered', () => {
    const plan = (0, config_1.planChunks)(config_1.MAX_TOTAL_BYTES);
    strict_1.default.equal(plan.length, (0, config_1.chunkCount)(config_1.MAX_TOTAL_BYTES));
    let cursor = 0;
    for (const chunk of plan) {
        strict_1.default.equal(chunk.offset, cursor);
        strict_1.default.ok(chunk.size > 0);
        strict_1.default.ok(chunk.size <= config_1.CHUNK_SIZE, 'no chunk may exceed the object-size cap');
        cursor += chunk.size;
    }
    strict_1.default.equal(cursor, config_1.MAX_TOTAL_BYTES, 'chunks must reconstruct the file exactly');
});
(0, node_test_1.default)('planChunks: every chunk stays under the free-tier 50 MB object cap', () => {
    for (const size of [1, 1024, 40 * 1024 * 1024, 50 * 1024 * 1024 - 1, config_1.MAX_TOTAL_BYTES]) {
        for (const chunk of (0, config_1.planChunks)(size)) {
            strict_1.default.ok(chunk.size <= 50 * 1000 * 1000, `chunk of ${chunk.size} bytes is too large`);
        }
    }
});
/* ----------------------------------------------------------------- capacity -- */
(0, node_test_1.default)('availableBytes never goes negative and accounts for reservations', () => {
    strict_1.default.equal((0, config_1.availableBytes)({ maxBytes: 1000, reservedBytes: 0, storedBytes: 0 }), 1000);
    strict_1.default.equal((0, config_1.availableBytes)({ maxBytes: 1000, reservedBytes: 400, storedBytes: 300 }), 300);
    strict_1.default.equal((0, config_1.availableBytes)({ maxBytes: 1000, reservedBytes: 900, storedBytes: 900 }), 0);
});
(0, node_test_1.default)('formatBytes renders human sizes', () => {
    strict_1.default.equal((0, config_1.formatBytes)(0), '0 B');
    strict_1.default.equal((0, config_1.formatBytes)(512), '512 B');
    strict_1.default.equal((0, config_1.formatBytes)(1024), '1.00 KB');
    strict_1.default.equal((0, config_1.formatBytes)(1024 * 1024), '1.00 MB');
    strict_1.default.equal((0, config_1.formatBytes)(400 * 1024 * 1024, { precise: true }), '400.00 MB');
});
/* --------------------------------------------------------------- file names -- */
(0, node_test_1.default)('sanitizeFileName strips traversal and control characters', () => {
    strict_1.default.equal((0, config_1.sanitizeFileName)('../../etc/passwd'), '-..-etc-passwd');
    const dotted = (0, config_1.sanitizeFileName)('../../../evil.mp4');
    strict_1.default.ok(!dotted.includes('/'), 'no path separators survive');
    strict_1.default.ok(!dotted.includes('\\'));
    strict_1.default.equal((0, config_1.sanitizeFileName)('a\u0000b\u001fc.mov'), 'abc.mov');
    strict_1.default.equal((0, config_1.sanitizeFileName)(''), 'clip.mp4');
    strict_1.default.equal((0, config_1.sanitizeFileName)(null), 'clip.mp4');
    strict_1.default.equal((0, config_1.sanitizeFileName)('   '), 'clip.mp4');
});
(0, node_test_1.default)('sanitizeFileName preserves unicode and iPhone-style names', () => {
    strict_1.default.equal((0, config_1.sanitizeFileName)('रात का वीडियो.mp4'), 'रात का वीडियो.mp4');
    strict_1.default.equal((0, config_1.sanitizeFileName)('IMG_4321.MOV'), 'IMG_4321.MOV');
    strict_1.default.equal((0, config_1.sanitizeFileName)('IMG 0001 (1).HEVC'), 'IMG 0001 (1).HEVC');
    strict_1.default.ok((0, config_1.sanitizeFileName)('x'.repeat(400)).length <= 180);
});
/* ------------------------------------------------------------- format rules -- */
(0, node_test_1.default)('accepts the formats an iPhone actually produces', () => {
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'IMG_0001.MOV', type: 'video/quicktime' }));
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'IMG_0002.MOV', type: '' }), 'iOS sometimes reports no MIME type');
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'IMG_0003.MOV', type: 'application/octet-stream' }));
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'hdr_clip.MP4', type: 'video/mp4' }));
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'clip.hevc', type: 'video/hevc' }));
    strict_1.default.ok((0, config_1.isAcceptableVideo)({ name: 'screen.mkv', type: 'video/x-matroska' }));
});
(0, node_test_1.default)('rejects non-video files', () => {
    strict_1.default.ok(!(0, config_1.isAcceptableVideo)({ name: 'photo.jpg', type: 'image/jpeg' }));
    strict_1.default.ok(!(0, config_1.isAcceptableVideo)({ name: 'IMG_0001.HEIC', type: 'image/heic' }));
    strict_1.default.ok(!(0, config_1.isAcceptableVideo)({ name: 'notes.txt', type: 'text/plain' }));
    strict_1.default.ok(!(0, config_1.isAcceptableVideo)({ name: 'payload.html', type: 'text/html' }));
    strict_1.default.ok(!(0, config_1.isAcceptableVideo)({ name: 'noextension', type: 'video/mp4' }));
});
(0, node_test_1.default)('normalizeMime fills in missing types from the extension', () => {
    strict_1.default.equal((0, config_1.normalizeMime)('', 'a.mov'), 'video/quicktime');
    strict_1.default.equal((0, config_1.normalizeMime)('application/octet-stream', 'b.mp4'), 'video/mp4');
    strict_1.default.equal((0, config_1.normalizeMime)('video/hevc', 'c.mov'), 'video/hevc');
    strict_1.default.equal((0, config_1.normalizeMime)(undefined, 'd.unknown'), 'application/octet-stream');
});
(0, node_test_1.default)('password policy', () => {
    strict_1.default.ok(!(0, config_1.isValidPassword)('12345'));
    strict_1.default.ok((0, config_1.isValidPassword)('123456'));
    strict_1.default.ok(!(0, config_1.isValidPassword)('x'.repeat(129)));
    strict_1.default.ok(!(0, config_1.isValidPassword)(undefined));
    strict_1.default.ok(!(0, config_1.isValidPassword)(123456));
});
(0, node_test_1.default)('object paths are namespaced, padded and unique per chunk', () => {
    const path = (0, config_1.objectPathFor)('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 7);
    strict_1.default.equal(path, 't/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222/0007');
    const other = (0, config_1.objectPathFor)('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 8);
    strict_1.default.notEqual(path, other);
});
/* ---------------------------------------------------------------- passwords -- */
(0, node_test_1.default)('password hashing verifies the right password and rejects the wrong one', async () => {
    const hash = await (0, crypto_1.hashPassword)('correct horse battery staple');
    strict_1.default.match(hash, /^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
    strict_1.default.ok(await (0, crypto_1.verifyPassword)('correct horse battery staple', hash));
    strict_1.default.ok(!(await (0, crypto_1.verifyPassword)('correct horse battery stapl', hash)));
    strict_1.default.ok(!(await (0, crypto_1.verifyPassword)('', hash)));
    strict_1.default.ok(!(await (0, crypto_1.verifyPassword)('correct horse battery staple', 'not-a-hash')));
    strict_1.default.ok(!(await (0, crypto_1.verifyPassword)('correct horse battery staple', 'scrypt$x$y$z$a$b')));
});
(0, node_test_1.default)('password hashing is salted (same password, different hashes)', async () => {
    const a = await (0, crypto_1.hashPassword)('same-password');
    const b = await (0, crypto_1.hashPassword)('same-password');
    strict_1.default.notEqual(a, b);
    strict_1.default.ok(await (0, crypto_1.verifyPassword)('same-password', a));
    strict_1.default.ok(await (0, crypto_1.verifyPassword)('same-password', b));
});
(0, node_test_1.default)('password hashing normalises unicode consistently', async () => {
    const composed = 'pässwörd-😀';
    const decomposed = composed.normalize('NFD');
    const hash = await (0, crypto_1.hashPassword)(composed);
    strict_1.default.ok(await (0, crypto_1.verifyPassword)(decomposed, hash), 'NFD/NFC differences must not lock a user out');
});
/* ------------------------------------------------------------------- grants -- */
const SECRET = 'test-secret-value-for-grants-0123456789';
(0, node_test_1.default)('grant round-trips and carries the transfer scope', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = (0, crypto_1.signGrant)({ t: 'transferA', iat: now, exp: now + 600, n: 'nonce', p: 'download' }, SECRET);
    const payload = (0, crypto_1.verifyGrant)(token, SECRET);
    strict_1.default.ok(payload);
    strict_1.default.equal(payload.t, 'transferA');
    strict_1.default.equal(payload.p, 'download');
});
(0, node_test_1.default)('expired grants are rejected', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = (0, crypto_1.signGrant)({ t: 'transferA', iat: now - 3600, exp: now - 1, n: 'n', p: 'download' }, SECRET);
    strict_1.default.equal((0, crypto_1.verifyGrant)(token, SECRET), null);
});
(0, node_test_1.default)('tampered grants are rejected', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = (0, crypto_1.signGrant)({ t: 'transferA', iat: now, exp: now + 600, n: 'n', p: 'download' }, SECRET);
    const [version, body, signature] = token.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ t: 'transferB', iat: now, exp: now + 600, n: 'n', p: 'download' })).toString('base64url');
    strict_1.default.equal((0, crypto_1.verifyGrant)(`${version}.${forgedBody}.${signature}`, SECRET), null, 'payload swap must fail');
    strict_1.default.equal((0, crypto_1.verifyGrant)(`${version}.${body}.${signature.slice(0, -2)}zz`, SECRET), null, 'signature change must fail');
    strict_1.default.equal((0, crypto_1.verifyGrant)(token, 'a-different-secret'), null, 'wrong secret must fail');
    strict_1.default.equal((0, crypto_1.verifyGrant)('garbage', SECRET), null);
    strict_1.default.equal((0, crypto_1.verifyGrant)('', SECRET), null);
    strict_1.default.equal((0, crypto_1.verifyGrant)(null, SECRET), null);
    strict_1.default.equal((0, crypto_1.verifyGrant)(`v2.${body}.${signature}`, SECRET), null, 'unknown version must fail');
});
(0, node_test_1.default)('safeEqual is length-safe and value-correct', () => {
    strict_1.default.ok((0, crypto_1.safeEqual)('abc', 'abc'));
    strict_1.default.ok(!(0, crypto_1.safeEqual)('abc', 'abd'));
    strict_1.default.ok(!(0, crypto_1.safeEqual)('abc', 'abcd'));
    strict_1.default.ok(!(0, crypto_1.safeEqual)('', 'a'));
});
(0, node_test_1.default)('tokens are high entropy and URL-safe', () => {
    const tokens = new Set();
    for (let index = 0; index < 200; index += 1)
        tokens.add((0, crypto_1.randomToken)(24));
    strict_1.default.equal(tokens.size, 200);
    for (const token of tokens) {
        strict_1.default.match(token, /^[A-Za-z0-9_-]+$/);
        strict_1.default.ok(token.length >= 30, 'at least 180 bits of base64url entropy');
    }
});
(0, node_test_1.default)('sha256Hex matches a known digest', () => {
    strict_1.default.equal((0, crypto_1.sha256Hex)('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
