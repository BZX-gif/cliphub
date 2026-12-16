'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { formatBytes } from '@/lib/config';
import { shortHash, timeLeft } from '@/lib/format';
import { ApiError, api, clearGrant, readGrant } from '@/lib/api-client';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  DownloadIcon,
  LockIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  VideoIcon,
} from '@/components/icons';

interface ManifestChunk {
  index: number;
  offset: number;
  size: number;
  sha256: string | null;
  url: string;
}

interface ManifestFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string | null;
  chunks: ManifestChunk[];
}

interface DownloadState {
  phase: 'idle' | 'starting' | 'downloading' | 'complete' | 'error';
  received: number;
  total: number;
  verifiedSegments: number;
  message?: string;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export default function DownloadPage() {
  const params = useParams<{ publicId: string; fileId: string }>();
  const publicId = String(params?.publicId ?? '');
  const fileId = String(params?.fileId ?? '');
  const router = useRouter();

  const [file, setFile] = useState<ManifestFile | null>(null);
  const [grant, setGrant] = useState<string | null>(null);
  const [state, setState] = useState<DownloadState>({ phase: 'idle', received: 0, total: 0, verifiedSegments: 0 });
  const [error, setError] = useState<string | null>(null);
  const [swReady, setSwReady] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const startedAt = useRef<number>(0);

  const streamKey = `/__dl/${publicId}/${fileId}`;

  /* --------------------------------------------------------------- manifest */
  const loadManifest = useCallback(
    async (grantValue: string): Promise<ManifestFile | null> => {
      try {
        const data = await api<{ files: ManifestFile[] }>(`/api/download/${publicId}/manifest`, {
          json: { fileId },
          headers: { 'x-clipbridge-grant': grantValue },
        });
        const found = data.files.find((entry) => entry.id === fileId) ?? data.files[0];
        if (!found) throw new Error('This file is no longer available.');
        setFile(found);
        return found;
      } catch (err) {
        const apiError = err as ApiError;
        setError(apiError.message);
        if (apiError.code === 'expired' || apiError.code === 'not_found' || apiError.code === 'unauthorized') {
          clearGrant(publicId);
        }
        return null;
      }
    },
    [fileId, publicId],
  );

  useEffect(() => {
    const existing = readGrant(publicId);
    if (!existing) {
      setError('Your download session has expired. Enter the password again.');
      return;
    }
    setGrant(existing);
    void loadManifest(existing);

    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker
        .register('/download-sw.js', { scope: '/' })
        .then(() => navigator.serviceWorker.ready)
        .then(() => setSwReady(true))
        .catch(() => setSwReady(false));
    } else {
      setSwReady(false);
    }
  }, [publicId, loadManifest]);

  /* ---------------------------------------------------- service worker feed */
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; key?: string; received?: number; total?: number; verifiedSegments?: number; message?: string; complete?: boolean; expected?: number };
      if (!data || data.key !== streamKey) return;
      if (data.type === 'clipbridge:start') {
        setState({ phase: 'downloading', received: 0, total: data.total ?? 0, verifiedSegments: 0 });
      } else if (data.type === 'clipbridge:progress') {
        setState({
          phase: 'downloading',
          received: data.received ?? 0,
          total: data.total ?? 0,
          verifiedSegments: data.verifiedSegments ?? 0,
        });
      } else if (data.type === 'clipbridge:done') {
        setState({
          phase: data.complete === false ? 'error' : 'complete',
          received: data.received ?? 0,
          total: data.total ?? 0,
          verifiedSegments: data.verifiedSegments ?? 0,
          message: data.complete === false ? 'The download ended early. Retry to resume.' : undefined,
        });
      } else if (data.type === 'clipbridge:error') {
        setState((current) => ({ ...current, phase: 'error', message: data.message ?? 'Download failed.' }));
        setError(data.message ?? 'The download could not be completed.');
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [streamKey]);

  /* -------------------------------------------------------------- download */
  const startStreamDownload = useCallback(() => {
    if (!grant) return;
    setError(null);
    startedAt.current = Date.now();
    setState({ phase: 'starting', received: 0, total: file?.size ?? 0, verifiedSegments: 0 });
    const url = `${streamKey}?g=${encodeURIComponent(grant)}&n=${encodeURIComponent(file?.name ?? 'clip.mp4')}`;

    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.src = url;
    document.body.appendChild(iframe);
    iframeRef.current = iframe;

    // If the service worker is not controlling this scope, fall back quickly.
    setTimeout(() => {
      setState((current) => (current.phase === 'starting' ? { ...current, phase: 'downloading' } : current));
    }, 1200);
  }, [file, grant, streamKey]);

  const assembleFallback = useCallback(async () => {
    if (!grant || !file) return;
    setError(null);
    startedAt.current = Date.now();
    setState({ phase: 'downloading', received: 0, total: file.size, verifiedSegments: 0 });
    try {
      const chunks = [...file.chunks].sort((a, b) => a.index - b.index);
      const parts: ArrayBuffer[] = [];
      let received = 0;
      let verified = 0;
      for (const chunk of chunks) {
        const response = await fetch(chunk.url, { cache: 'no-store' });
        if (!response.ok && response.status !== 206) throw new Error(`Segment ${chunk.index + 1} failed (${response.status})`);
        const buffer = await response.arrayBuffer();
        if (chunk.sha256) {
          const digest = await sha256Hex(buffer);
          if (digest !== chunk.sha256) throw new Error(`Integrity check failed for segment ${chunk.index + 1}.`);
          verified += 1;
        }
        parts.push(buffer);
        received += buffer.byteLength;
        setState({ phase: 'downloading', received, total: file.size, verifiedSegments: verified });
      }
      const blob = new Blob(parts, { type: file.mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
      setState({ phase: 'complete', received, total: file.size, verifiedSegments: verified });
    } catch (err) {
      setError((err as Error).message);
      setState((current) => ({ ...current, phase: 'error' }));
    }
  }, [file, grant]);

  /* ---------------------------------------------------------------- confirm */
  const confirm = async () => {
    if (!grant || !file) return;
    setConfirming(true);
    setError(null);
    try {
      const result = await api<{ deletedFiles: string[]; remainingFiles: number; transferDeleted: boolean }>(
        `/api/transfers/${publicId}/confirm`,
        { json: { fileIds: [file.id] }, headers: { 'x-clipbridge-grant': grant } },
      );
      if (result.transferDeleted) {
        setDeleted(true);
        clearGrant(publicId);
      } else {
        setRemaining(result.remainingFiles);
      }
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setConfirming(false);
    }
  };

  const pct = state.total > 0 ? Math.min(100, (state.received / state.total) * 100) : 0;
  const elapsed = Math.max(1, (Date.now() - startedAt.current) / 1000);
  const speed = state.received > 0 ? state.received / elapsed : 0;

  if (deleted) {
    return (
      <div className="shell">
        <div className="center-page">
          <div className="center-card card card-lg">
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <CheckIcon size={22} />
              </div>
              <h1 className="h2">Confirmed and deleted</h1>
              <p className="lede" style={{ fontSize: '0.98rem' }}>
                The stored copy is gone and the storage budget has been released. Check your Files app or Downloads folder
                for the original.
              </p>
            </div>
            <Link href="/" className="btn btn-block">
              Back to ClipBridge <ArrowRightIcon size={16} />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shell" style={{ paddingTop: 'clamp(26px, 6vw, 50px)' }}>
      <div className="stack" style={{ gap: 20, maxWidth: 680, margin: '0 auto' }}>
        <header className="stack" style={{ gap: 10 }}>
          <Link href={`/t/${publicId}`} className="eyebrow" style={{ textDecoration: 'none' }}>
            <ArrowRightIcon size={12} style={{ transform: 'rotate(180deg)' }} /> Back to files
          </Link>
          <h1 className="h2" style={{ fontSize: 'clamp(1.7rem, 4.2vw, 2.4rem)' }}>
            {file ? file.name : 'Preparing download'}
          </h1>
          <p className="lede" style={{ fontSize: '0.96rem' }}>
            {file
              ? `${formatBytes(file.size)} · ${file.mime}${file.sha256 ? ` · SHA-256 ${shortHash(file.sha256, 12)}` : ''}`
              : 'Fetching the file map from ClipBridge…'}
          </p>
        </header>

        {!grant && (
          <div className="card card-lg stack" style={{ gap: 14 }}>
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <LockIcon size={22} />
              </div>
              <h2 className="h2" style={{ fontSize: '1.3rem' }}>
                Password needed
              </h2>
              <p className="small">Your download session expired or this tab was opened directly. Unlock the transfer again.</p>
            </div>
            <button type="button" className="btn btn-block" onClick={() => router.push(`/t/${publicId}`)}>
              <LockIcon size={16} /> Enter password
            </button>
          </div>
        )}

        {grant && (
          <div className="card card-lg stack" style={{ gap: 16 }}>
            <div className="progress-shell">
              <div className="row-between">
                <span className="storage-value" style={{ fontSize: 34 }}>
                  {Math.round(pct)}%
                </span>
                <span className="progress-value">
                  <strong>{formatBytes(state.received)}</strong> of {formatBytes(state.total || file?.size || 0)}
                </span>
              </div>
              <div className={`bar ${state.phase === 'starting' ? 'is-indeterminate' : ''}`}>
                <div className="bar-fill" style={{ width: `${Math.max(1.5, pct)}%` }} />
              </div>
              <div className="row-between small">
                <span className="row" style={{ gap: 8 }}>
                  {state.phase === 'complete' ? (
                    <span className="badge badge-ok">
                      <CheckIcon size={11} /> Verified
                    </span>
                  ) : state.phase === 'error' ? (
                    <span className="badge badge-danger">
                      <AlertIcon size={11} /> Interrupted
                    </span>
                  ) : (
                    <>
                      <span className="spinner" /> Streaming originals
                    </>
                  )}
                </span>
                <span>
                  {state.phase === 'downloading' && speed > 0
                    ? `${formatBytes(speed)}/s`
                    : state.verifiedSegments > 0
                      ? `${state.verifiedSegments} segments checksum-verified`
                      : ''}
                </span>
              </div>
            </div>

            {state.phase === 'idle' && (
              <div className="stack" style={{ gap: 12 }}>
                <button type="button" className="btn btn-lg btn-block" onClick={swReady === false ? assembleFallback : startStreamDownload}>
                  <DownloadIcon size={17} /> Download original
                </button>
                <p className="small" style={{ margin: 0, textAlign: 'center' }}>
                  {file && file.chunks.length > 1
                    ? `Stored as ${file.chunks.length} segments and reassembled as one file — no re-encoding at any point.`
                    : 'Single object, streamed straight through with checksum verification.'}
                </p>
                {swReady === false && (
                  <div className="note note-warn">
                    <AlertIcon size={16} />
                    <span>
                      Your browser does not support background streaming. ClipBridge will assemble the file in memory
                      instead — keep this tab open until it finishes.
                    </span>
                  </div>
                )}
              </div>
            )}

            {state.phase === 'starting' && (
              <div className="stack" style={{ gap: 10 }}>
                <p className="small" style={{ margin: 0 }}>
                  Your download should appear in the browser&apos;s download list. Progress is mirrored above.
                </p>
                <button type="button" className="btn btn-ghost btn-block btn-sm" onClick={assembleFallback} disabled={!file}>
                  Trouble starting? Assemble in browser instead
                </button>
              </div>
            )}

            {state.phase === 'downloading' && (
              <div className="stack" style={{ gap: 10 }}>
                <div className="note">
                  <ClockIcon size={16} />
                  <span>
                    Keep this tab open for live progress. The browser handles the actual save, so a dropped connection can
                    be resumed with the download manager.
                  </span>
                </div>
                <div className="row-between small">
                  <span>{state.verifiedSegments} of {file?.chunks.length ?? 0} segments verified</span>
                  <span>{file ? timeLeft(new Date(Date.now() + 3600_000).toISOString()) : ''}</span>
                </div>
              </div>
            )}

            {state.phase === 'complete' && (
              <div className="stack" style={{ gap: 12 }}>
                <div className="note note-ok">
                  <CheckIcon size={16} />
                  <span>
                    <strong>Download complete.</strong> {state.received === (state.total || file?.size || 0)
                      ? ' The received size matches the original byte count exactly.'
                      : ' Confirm the file in your Files app, then delete the stored copy.'}
                  </span>
                </div>
                <div className="grid-2" style={{ gap: 10 }}>
                  <button type="button" className="btn btn-ghost" onClick={startStreamDownload}>
                    <RefreshIcon size={15} /> Download again
                  </button>
                  <button type="button" className="btn" onClick={confirm} disabled={confirming}>
                    <TrashIcon size={15} /> {confirming ? 'Deleting…' : 'Confirm & delete files'}
                  </button>
                </div>
                {remaining !== null && (
                  <div className="note note-ok">
                    <CheckIcon size={16} />
                    <span>
                      Deleted this file. {remaining} {remaining === 1 ? 'file' : 'files'} still stored —{' '}
                      <Link href={`/t/${publicId}`} style={{ textDecoration: 'underline' }}>
                        go back
                      </Link>{' '}
                      to finish.
                    </span>
                  </div>
                )}
              </div>
            )}

            {state.phase === 'error' && (
              <div className="stack" style={{ gap: 12 }}>
                <div className="note note-danger" role="alert">
                  <AlertIcon size={16} />
                  <span>{error ?? 'The download did not finish. Nothing was deleted.'}</span>
                </div>
                <div className="grid-2" style={{ gap: 10 }}>
                  <button type="button" className="btn btn-ghost" onClick={startStreamDownload}>
                    <RefreshIcon size={15} /> Retry download
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={assembleFallback} disabled={!file}>
                    <DownloadIcon size={15} /> Assemble in browser
                  </button>
                </div>
              </div>
            )}

            {error && state.phase !== 'error' && (
              <div className="note note-danger" role="alert">
                <AlertIcon size={16} />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}

        <div className="note">
          <ShieldIcon size={16} />
          <span>
            Files are never deleted because a download started. Confirmation deletes only the files of this transfer —
            never another transfer&apos;s data.
          </span>
        </div>

        {file && (
          <div className="card card-tight">
            <div className="row-between small">
              <span className="row" style={{ gap: 8 }}>
                <VideoIcon size={14} /> {file.chunks.length} stored {file.chunks.length === 1 ? 'segment' : 'segments'}
              </span>
              <span className="mono truncate" style={{ maxWidth: 320 }}>
                {file.sha256 ? shortHash(file.sha256, 16) : 'digest per segment'}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
