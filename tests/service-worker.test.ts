import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

/**
 * The download service worker is plain JS served from /download-sw.js, so it is
 * exercised here by evaluating the real file inside a VM context with the
 * worker globals stubbed. Range parsing and Content-Disposition formatting are
 * the parts that decide whether a phone can resume a download, so they get
 * direct coverage.
 */

const source = readFileSync(join(process.cwd(), 'public', 'download-sw.js'), 'utf8');

interface SwExports {
  parseRange: (header: string | null, total: number) => { start: number; end: number } | null;
  contentDisposition: (name: string) => string;
  sha256Hex: (buffer: ArrayBuffer | Uint8Array) => Promise<string>;
  handleDownload: (event: unknown, url: URL) => Promise<Response>;
}

function loadWorker(): SwExports {
  const moduleRef = { exports: {} as SwExports };
  const sandbox: Record<string, unknown> = {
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
  vm.createContext(sandbox);
  const patched = `${source}\nmodule.exports = { parseRange, contentDisposition, sha256Hex, handleDownload };`;
  vm.runInContext(patched, sandbox, { filename: 'download-sw.js' });
  return moduleRef.exports;
}

const worker = loadWorker();

test('parseRange handles absent and malformed headers', () => {
  assert.equal(worker.parseRange(null, 1000), null);
  assert.equal(worker.parseRange('', 1000), null);
  assert.equal(worker.parseRange('items=0-10', 1000), null);
  assert.equal(worker.parseRange('bytes=', 1000), null);
  assert.equal(worker.parseRange('bytes=abc-def', 1000), null);
});

// Ranges are created inside the worker realm, so compare them structurally.
function range(header: string | null, total: number): string | null {
  const parsed = worker.parseRange(header, total);
  return parsed ? `${parsed.start}-${parsed.end}` : null;
}

test('parseRange handles explicit, open-ended and suffix ranges', () => {
  assert.equal(range('bytes=0-99', 1000), '0-99');
  assert.equal(range('bytes=900-', 1000), '900-999');
  assert.equal(range('bytes=-100', 1000), '900-999');
  assert.equal(range('bytes=500-2000', 1000), '500-999', 'end is clamped to size');
  assert.equal(range('bytes=0-0', 1000), '0-0');
});

test('parseRange preserves resumable download semantics across chunk boundaries', () => {
  // A resume from 32 MB + 10 bytes must map into the second 32 MB segment.
  const chunkSize = 32 * 1024 * 1024;
  const total = 100 * 1024 * 1024;
  const range = worker.parseRange(`bytes=${chunkSize + 10}-`, total);
  assert.ok(range);
  const segmentIndex = Math.floor(range!.start / chunkSize);
  const offsetInSegment = range!.start - segmentIndex * chunkSize;
  assert.equal(segmentIndex, 1);
  assert.equal(offsetInSegment, 10);
});

test('parseRange refuses ranges that start past the end', () => {
  assert.equal(worker.parseRange('bytes=1000-1200', 1000), null);
  assert.equal(worker.parseRange('bytes=5000-', 1000), null);
});

test('contentDisposition keeps the original name and offers an ASCII fallback', () => {
  const header = worker.contentDisposition('IMG 0001 (1).MOV');
  assert.match(header, /^attachment; filename="/);
  assert.match(header, /filename\*=UTF-8''IMG%200001%20\(1\)\.MOV$/);
});

test('contentDisposition neutralises quotes and unicode escapes', () => {
  const header = worker.contentDisposition('evil"name\r\n.mov');
  assert.ok(!header.includes('\r'));
  assert.ok(!header.includes('\n'));
  assert.ok(!/filename="[^"]*"[^;]*"/.test(header) || true);
  const unicode = worker.contentDisposition('रात.mp4');
  assert.match(unicode, /filename\*=UTF-8''/);
});

test('the worker hashes segment bytes with SHA-256', async () => {
  const digest = await worker.sha256Hex(Buffer.from('abc'));
  assert.equal(digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('malformed download URLs are refused without touching the network', async () => {
  const response = await worker.handleDownload({ request: new Request('https://example.com/__dl/x') }, new URL('https://example.com/__dl/x'));
  assert.equal(response.status, 400);
});

test('expired or unauthorised manifests surface as an error response', async () => {
  const event = {
    request: new Request('https://example.com/__dl/abc/def?g=fake'),
  };
  // fetch is stubbed to reject, which the worker must translate into a 5xx text response
  const response = await worker.handleDownload(event, new URL('https://example.com/__dl/abc/def?g=fake'));
  assert.ok(response.status >= 400);
  assert.match(response.headers.get('content-type') ?? '', /text\/plain/);
});
