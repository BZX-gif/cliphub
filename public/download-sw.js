/* ClipBridge download service worker.
 *
 * Files are stored as ordered segments (the free storage tier caps a single
 * object at 50 MB). This worker reassembles them into one continuous HTTP
 * response, so the phone's download manager sees a normal file with proper
 * Content-Length, Content-Disposition and byte-range support (pause/resume).
 *
 * Every complete segment is re-hashed with SHA-256 and compared with the digest
 * recorded at upload time. Any mismatch aborts the download instead of silently
 * saving corrupted bytes.
 */

const PREFIX = '/__dl/';
const CHUNK_RETRIES = 3;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(PREFIX)) return;
  if (event.request.method !== 'GET') return;
  event.respondWith(handleDownload(event, url));
});

function notify(message) {
  return self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((clients) => {
    for (const client of clients) client.postMessage(message);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function errorResponse(status, message) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function parseRange(header, total) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const startRaw = match[1];
  const endRaw = match[2];
  if (startRaw === '' && endRaw === '') return null;
  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(startRaw);
  const end = endRaw === '' ? total - 1 : Math.min(Number(endRaw), total - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null;
  return { start, end };
}

function contentDisposition(name) {
  const fallback = (name || 'clip.mp4').replace(/[^\w.\- ]+/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name || 'clip.mp4')}`;
}

async function loadManifest(publicId, fileId, grant) {
  const response = await fetch(`/api/download/${publicId}/manifest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-clipbridge-grant': grant },
    body: JSON.stringify({ fileId }),
    cache: 'no-store',
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = `Transfer unavailable (${response.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error?.message) message = parsed.error.message;
    } catch {
      /* keep default */
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  const file = (data.files || []).find((entry) => entry.id === fileId) || (data.files || [])[0];
  if (!file) throw Object.assign(new Error('File not found in this transfer.'), { status: 404 });
  return file;
}

async function fetchSegment(chunk, range) {
  let attempt = 0;
  let lastError = null;
  while (attempt < CHUNK_RETRIES) {
    try {
      const headers = {};
      if (range) headers.Range = `bytes=${range.start}-${range.end}`;
      const response = await fetch(chunk.url, { headers, cache: 'no-store' });
      if (!response.ok && response.status !== 206) {
        throw new Error(`Segment fetch failed (${response.status})`);
      }
      const buffer = await response.arrayBuffer();
      return buffer;
    } catch (error) {
      lastError = error;
      attempt += 1;
      if (attempt < CHUNK_RETRIES) await sleep(500 * 2 ** attempt);
    }
  }
  throw lastError || new Error('Segment fetch failed');
}

async function handleDownload(event, url) {
  const key = url.pathname;
  const parts = url.pathname.slice(PREFIX.length).split('/');
  const publicId = parts[0];
  const fileId = parts[1];
  const grant = url.searchParams.get('g') || '';
  const requestedName = url.searchParams.get('n') || '';

  if (!publicId || !fileId || !grant) return errorResponse(400, 'Malformed download link.');

  let file;
  try {
    file = await loadManifest(publicId, fileId, grant);
  } catch (error) {
    return errorResponse(error.status && error.status >= 400 && error.status < 500 ? error.status : 502, error.message);
  }

  const chunks = [...file.chunks].sort((a, b) => a.index - b.index);
  const total = Number(file.size);
  const range = parseRange(event.request.headers.get('range'), total);
  const start = range ? range.start : 0;
  const end = range ? range.end : total - 1;
  const length = end - start + 1;

  await notify({ type: 'clipbridge:start', key, name: file.name, total, start, end });

  let received = 0;
  let verifiedSegments = 0;
  let verifyFailures = 0;
  let fullSegments = 0;

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for (const chunk of chunks) {
          const chunkStart = Number(chunk.offset);
          const chunkEnd = chunkStart + Number(chunk.size) - 1;
          if (chunkEnd < start) continue;
          if (chunkStart > end) break;

          const sliceStart = Math.max(start, chunkStart);
          const sliceEnd = Math.min(end, chunkEnd);
          const isWholeChunk = sliceStart === chunkStart && sliceEnd === chunkEnd;
          const relative = { start: sliceStart - chunkStart, end: sliceEnd - chunkStart };

          const buffer = await fetchSegment(chunk, isWholeChunk ? null : relative);

          if (isWholeChunk) {
            fullSegments += 1;
            if (chunk.sha256) {
              const digest = await sha256Hex(buffer);
              if (digest === chunk.sha256) {
                verifiedSegments += 1;
              } else {
                verifyFailures += 1;
                throw new Error(
                  `Integrity check failed for part ${chunk.index + 1} of ${file.name}. The bytes did not match the recorded SHA-256.`,
                );
              }
            }
          }

          controller.enqueue(new Uint8Array(buffer));
          received += buffer.byteLength;
          await notify({
            type: 'clipbridge:progress',
            key,
            received,
            total,
            expected: length,
            verifiedSegments,
            verifyFailures,
          });
        }

        controller.close();
        await notify({
          type: 'clipbridge:done',
          key,
          received,
          total,
          expected: length,
          verifiedSegments,
          verifyFailures,
          complete: received === length,
        });
      } catch (error) {
        try {
          controller.error(error);
        } catch {
          /* already closed */
        }
        await notify({ type: 'clipbridge:error', key, message: error.message, received, total, expected: length });
      }
    },
  });

  const headers = {
    'Content-Type': file.mime || 'application/octet-stream',
    'Content-Length': String(length),
    'Content-Disposition': contentDisposition(requestedName || file.name),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-ClipBridge-Segments': String(chunks.length),
  };

  if (range) {
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    return new Response(stream, { status: 206, headers });
  }

  return new Response(stream, { status: 200, headers });
}
