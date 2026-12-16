'use client';

import { planChunks } from './config';
import { api } from './api-client';
import type { CreatedTransfer } from '@/components/upload-session';

export interface FileProgress {
  index: number;
  name: string;
  size: number;
  uploaded: number;
  chunksDone: number;
  chunkCount: number;
  status: 'pending' | 'uploading' | 'done' | 'error';
  error?: string;
}

export interface UploadState {
  phase: 'preparing' | 'uploading' | 'verifying' | 'done' | 'error';
  totalBytes: number;
  uploadedBytes: number;
  files: FileProgress[];
  error?: string;
}

interface UploadUrlsResponse {
  fileId: string;
  chunkSize: number;
  urls: Array<{ index: number; offset: number; size: number; url: string }>;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** PUT one segment with real byte-level progress (XHR is the only API that
 *  reports upload progress reliably on iOS Safari and Android Chrome). */
function putSegment(
  url: string,
  body: ArrayBuffer,
  anonKey: string,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('x-upsert', 'true');
    // Signed upload URLs still need the project's public key; the bucket has no
    // anon policies, so this key on its own grants no access to anything.
    if (anonKey) {
      xhr.setRequestHeader('apikey', anonKey);
      xhr.setRequestHeader('authorization', `Bearer ${anonKey}`);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(event.loaded, body.byteLength));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(body.byteLength);
        resolve();
      } else {
        reject(new Error(`Segment upload failed (${xhr.status})${xhr.responseText ? `: ${xhr.responseText.slice(0, 160)}` : ''}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading a segment'));
    xhr.ontimeout = () => reject(new Error('Segment upload timed out'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface UploadOptions {
  created: CreatedTransfer;
  files: File[];
  anonKey: string;
  signal: AbortSignal;
  onState: (state: UploadState) => void;
}

export interface UploadResult {
  totalBytes: number;
}

export async function runUpload({ created, files, anonKey, signal, onState }: UploadOptions): Promise<UploadResult> {
  const fileProgress: FileProgress[] = created.files.map((meta, index) => ({
    index,
    name: meta.name,
    size: files[index]?.size ?? meta.size,
    uploaded: 0,
    chunksDone: 0,
    chunkCount: meta.chunkCount,
    status: 'pending',
  }));

  const totalBytes = fileProgress.reduce((sum, file) => sum + file.size, 0);
  const digests = new Map<string, Array<{ index: number; sha256: string }>>();
  const authHeaders = { Authorization: `Bearer ${created.uploadToken}` };

  const emit = (phase: UploadState['phase'], extra: Partial<UploadState> = {}) => {
    onState({
      phase,
      totalBytes,
      uploadedBytes: fileProgress.reduce((sum, file) => sum + Math.min(file.uploaded, file.size), 0),
      files: fileProgress.map((file) => ({ ...file })),
      ...extra,
    });
  };

  emit('uploading');

  for (let index = 0; index < created.files.length; index += 1) {
    if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
    const file = files[index];
    const meta = created.files[index];
    if (!file || !meta) continue;

    fileProgress[index].status = 'uploading';
    emit('uploading');

    const chunks = planChunks(file.size, created.chunkSize);
    const fileDigests: Array<{ index: number; sha256: string }> = [];
    const batchSize = 12;

    for (let start = 0; start < chunks.length; start += batchSize) {
      if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      const end = Math.min(start + batchSize - 1, chunks.length - 1);
      const { urls } = await api<UploadUrlsResponse>(`/api/transfers/${created.publicId}/upload-urls`, {
        json: { fileId: meta.id, fromChunk: start, toChunk: end },
        headers: authHeaders,
      });

      for (const entry of urls) {
        if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
        const chunk = chunks[entry.index];
        if (!chunk) continue;

        const buffer = await file.slice(chunk.offset, chunk.offset + chunk.size).arrayBuffer();
        const digest = await sha256Hex(buffer);

        let attempt = 0;
        let lastError: unknown = null;
        let currentUrl = entry.url;

        while (attempt < 4) {
          try {
            await putSegment(
              currentUrl,
              buffer,
              anonKey,
              (loaded) => {
                fileProgress[index].uploaded = chunk.offset + loaded;
                emit('uploading');
              },
              signal,
            );
            lastError = null;
            break;
          } catch (error) {
            if ((error as Error)?.name === 'AbortError') throw error;
            lastError = error;
            attempt += 1;
            if (attempt >= 4) break;
            await sleep(700 * 2 ** (attempt - 1));
            try {
              // Signed URLs are short lived: mint a fresh one for the retry.
              const refreshed = await api<UploadUrlsResponse>(`/api/transfers/${created.publicId}/upload-urls`, {
                json: { fileId: meta.id, fromChunk: entry.index, toChunk: entry.index },
                headers: authHeaders,
              });
              if (refreshed.urls[0]) currentUrl = refreshed.urls[0].url;
            } catch {
              /* keep the existing URL and retry */
            }
          }
        }

        if (lastError) {
          fileProgress[index].status = 'error';
          fileProgress[index].error = (lastError as Error)?.message ?? 'Upload failed';
          throw lastError;
        }

        fileProgress[index].uploaded = chunk.offset + chunk.size;
        fileProgress[index].chunksDone += 1;
        fileDigests.push({ index: entry.index, sha256: digest });
        emit('uploading');
      }
    }

    digests.set(meta.id, fileDigests);
    fileProgress[index].uploaded = file.size;
    fileProgress[index].status = 'done';
    emit('uploading');
  }

  emit('verifying');

  const finalized = await api<{ totalBytes: number }>(`/api/transfers/${created.publicId}/finalize`, {
    json: {
      files: created.files.map((meta, index) => ({
        fileId: meta.id,
        size: files[index]?.size ?? meta.size,
        chunks: digests.get(meta.id) ?? [],
      })),
    },
    headers: authHeaders,
  });

  emit('done');
  return { totalBytes: finalized.totalBytes };
}
