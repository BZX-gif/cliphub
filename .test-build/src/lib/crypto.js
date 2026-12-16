"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCRYPT_P = exports.SCRYPT_R = exports.SCRYPT_N = void 0;
exports.randomToken = randomToken;
exports.randomHex = randomHex;
exports.sha256Hex = sha256Hex;
exports.safeEqual = safeEqual;
exports.hashPassword = hashPassword;
exports.verifyPassword = verifyPassword;
exports.signGrant = signGrant;
exports.verifyGrant = verifyGrant;
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const scrypt = (0, node_util_1.promisify)(node_crypto_1.scrypt);
const SCRYPT_N = 16384;
exports.SCRYPT_N = SCRYPT_N;
const SCRYPT_R = 8;
exports.SCRYPT_R = SCRYPT_R;
const SCRYPT_P = 1;
exports.SCRYPT_P = SCRYPT_P;
const KEY_LEN = 32;
/* ------------------------------------------------------------------ tokens */
/** URL-safe, cryptographically random identifier. */
function randomToken(bytes = 24) {
    return (0, node_crypto_1.randomBytes)(bytes).toString('base64url');
}
function randomHex(bytes = 32) {
    return (0, node_crypto_1.randomBytes)(bytes).toString('hex');
}
function sha256Hex(input) {
    return (0, node_crypto_1.createHash)('sha256').update(input).digest('hex');
}
/** Constant-time comparison of two hex/base64 strings of any length. */
function safeEqual(a, b) {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) {
        // still burn the comparison to avoid trivially leaking length
        (0, node_crypto_1.timingSafeEqual)(bufA, bufA);
        return false;
    }
    return (0, node_crypto_1.timingSafeEqual)(bufA, bufB);
}
/* --------------------------------------------------------------- passwords */
/** scrypt with a per-password salt; format is self-describing so the
 *  parameters can be upgraded later without breaking old rows. */
async function hashPassword(password) {
    const salt = (0, node_crypto_1.randomBytes)(16);
    const derived = await scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}
async function verifyPassword(password, stored) {
    try {
        const parts = String(stored).split('$');
        if (parts.length !== 6 || parts[0] !== 'scrypt')
            return false;
        const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
        const N = Number(nStr);
        const r = Number(rStr);
        const p = Number(pStr);
        if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p))
            return false;
        const salt = Buffer.from(saltB64, 'base64');
        const expected = Buffer.from(hashB64, 'base64');
        const derived = await scrypt(password.normalize('NFKC'), salt, expected.length || KEY_LEN, { N, r, p });
        return derived.length === expected.length && (0, node_crypto_1.timingSafeEqual)(derived, expected);
    }
    catch {
        return false;
    }
}
function b64url(input) {
    return Buffer.from(input).toString('base64url');
}
function signGrant(payload, secret) {
    const body = b64url(JSON.stringify(payload));
    const sig = (0, node_crypto_1.createHmac)('sha256', secret).update(body).digest('base64url');
    return `v1.${body}.${sig}`;
}
function verifyGrant(token, secret, now = Math.floor(Date.now() / 1000)) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096)
        return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1')
        return null;
    const [, body, sig] = parts;
    const expected = (0, node_crypto_1.createHmac)('sha256', secret).update(body).digest('base64url');
    if (!safeEqual(sig, expected))
        return null;
    let payload;
    try {
        payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    }
    catch {
        return null;
    }
    if (!payload || typeof payload !== 'object')
        return null;
    if (typeof payload.t !== 'string' || typeof payload.exp !== 'number')
        return null;
    if (payload.exp <= now)
        return null;
    if (typeof payload.p !== 'string')
        return null;
    return payload;
}
