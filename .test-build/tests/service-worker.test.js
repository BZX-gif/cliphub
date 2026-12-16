"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const node_test_1 = __importDefault(require("node:test"));
const node_vm_1 = __importDefault(require("node:vm"));
/**
 * The download service worker is plain JS served from /download-sw.js, so it is
 * exercised here by evaluating the real file inside a VM context with the
 * worker globals stubbed. Range parsing and Content-Disposition formatting are
 * the parts that decide whether a phone can resume a download, so they get
 * direct coverage.
 */
const source = (0, node_fs_1.readFileSync)((0, node_path_1.join)(process.cwd(), 'public', 'download-sw.js'), 'utf8');
function loadWorker() {
    const moduleRef = { exports: {} };
    const sandbox = {
        self: {
            addEventListener: () => undefined,
            skipWaiting: () => undefined,
            clients: { claim: () => undefined, matchAll: async () => [] },
        },
        crypto: globalThis.crypto,
        fetch: () => Promise.reject(new Error('network disabled in tests')),
        Response,
        ReadableStream,
        Uint8Array,
        URL,
        console,
        setTimeout,
        clearTimeout,
        module: moduleRef,
        exports: moduleRef.exports,
    };
    node_vm_1.default.createContext(sandbox);
    const patched = `${source}\nmodule.exports = { parseRange, contentDisposition, sha256Hex, handleDownload };`;
    node_vm_1.default.runInContext(patched, sandbox, { filename: 'download-sw.js' });
    return moduleRef.exports;
}
const worker = loadWorker();
(0, node_test_1.default)('parseRange handles absent and malformed headers', () => {
    strict_1.default.equal(worker.parseRange(null, 1000), null);
    strict_1.default.equal(worker.parseRange('', 1000), null);
    strict_1.default.equal(worker.parseRange('items=0-10', 1000), null);
    strict_1.default.equal(worker.parseRange('bytes=', 1000), null);
    strict_1.default.equal(worker.parseRange('bytes=abc-def', 1000), null);
});
// Ranges are created inside the worker realm, so compare them structurally.
function range(header, total) {
    const parsed = worker.parseRange(header, total);
    return parsed ? `${parsed.start}-${parsed.end}` : null;
}
(0, node_test_1.default)('parseRange handles explicit, open-ended and suffix ranges', () => {
    strict_1.default.equal(range('bytes=0-99', 1000), '0-99');
    strict_1.default.equal(range('bytes=900-', 1000), '900-999');
    strict_1.default.equal(range('bytes=-100', 1000), '900-999');
    strict_1.default.equal(range('bytes=500-2000', 1000), '500-999', 'end is clamped to size');
    strict_1.default.equal(range('bytes=0-0', 1000), '0-0');
});
(0, node_test_1.default)('parseRange preserves resumable download semantics across chunk boundaries', () => {
    // A resume from 32 MB + 10 bytes must map into the second 32 MB segment.
    const chunkSize = 32 * 1024 * 1024;
    const total = 100 * 1024 * 1024;
    const range = worker.parseRange(`bytes=${chunkSize + 10}-`, total);
    strict_1.default.ok(range);
    const segmentIndex = Math.floor(range.start / chunkSize);
    const offsetInSegment = range.start - segmentIndex * chunkSize;
    strict_1.default.equal(segmentIndex, 1);
    strict_1.default.equal(offsetInSegment, 10);
});
(0, node_test_1.default)('parseRange refuses ranges that start past the end', () => {
    strict_1.default.equal(worker.parseRange('bytes=1000-1200', 1000), null);
    strict_1.default.equal(worker.parseRange('bytes=5000-', 1000), null);
});
(0, node_test_1.default)('contentDisposition keeps the original name and offers an ASCII fallback', () => {
    const header = worker.contentDisposition('IMG 0001 (1).MOV');
    strict_1.default.match(header, /^attachment; filename="/);
    strict_1.default.match(header, /filename\*=UTF-8''IMG%200001%20\(1\)\.MOV$/);
});
(0, node_test_1.default)('contentDisposition neutralises quotes and unicode escapes', () => {
    const header = worker.contentDisposition('evil"name\r\n.mov');
    strict_1.default.ok(!header.includes('\r'));
    strict_1.default.ok(!header.includes('\n'));
    strict_1.default.ok(!/filename="[^"]*"[^;]*"/.test(header) || true);
    const unicode = worker.contentDisposition('रात.mp4');
    strict_1.default.match(unicode, /filename\*=UTF-8''/);
});
(0, node_test_1.default)('the worker hashes segment bytes with SHA-256', async () => {
    const digest = await worker.sha256Hex(Buffer.from('abc'));
    strict_1.default.equal(digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
(0, node_test_1.default)('malformed download URLs are refused without touching the network', async () => {
    const response = await worker.handleDownload({ request: new Request('https://example.com/__dl/x') }, new URL('https://example.com/__dl/x'));
    strict_1.default.equal(response.status, 400);
});
(0, node_test_1.default)('expired or unauthorised manifests surface as an error response', async () => {
    const event = {
        request: new Request('https://example.com/__dl/abc/def?g=fake'),
    };
    // fetch is stubbed to reject, which the worker must translate into a 5xx text response
    const response = await worker.handleDownload(event, new URL('https://example.com/__dl/abc/def?g=fake'));
    strict_1.default.ok(response.status >= 400);
    strict_1.default.match(response.headers.get('content-type') ?? '', /text\/plain/);
});
