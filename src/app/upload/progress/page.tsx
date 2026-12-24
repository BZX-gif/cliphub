'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatBytes, isImageFile } from '@/lib/config';
import { timeLeft } from '@/lib/format';
import { formatBytes as fbytes } from '@/lib/config';
import { ApiError, api } from '@/lib/api-client';
import { useUploadSession } from '@/components/upload-session';
import { runUpload, type UploadState } from '@/lib/upload-engine';
import { AlertIcon, ArrowRightIcon, CheckIcon, ClockIcon, PhotoIcon, RefreshIcon, UploadIcon, VideoIcon, XIcon } from '@/components/icons';

const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';

let activeRun: { publicId: string; controller: AbortController } | null = null;

export default function UploadProgressPage() {
  const router = useRouter();
  const { created, files } = useUploadSession();
  const [state, setState] = useState<UploadState | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const startedAt = useRef<number>(Date.now());
  const finished = useRef(false);

  const start = useCallback(
    async (controller: AbortController) => {
      if (!created) return;
      setFatal(null);
      startedAt.current = Date.now();
      try {
        await runUpload({
          created,
          files,
          anonKey: ANON_KEY,
          signal: controller.signal,
          onState: setState,
        });
        finished.current = true;
        router.replace(`/sent/${created.publicId}`);
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') return;
        if (error instanceof ApiError) {
          setFatal(error.message);
        } else {
          setFatal((error as Error)?.message || 'The upload stopped unexpectedly.');
        }
        setState((current) => (current ? { ...current, phase: 'error' } : current));
      }
    },
    [created, files, router],
  );

  useEffect(() => {
    if (!created) return;
    if (activeRun && activeRun.publicId === created.publicId) {
      // A remount in React strict mode: reuse the in-flight run.
      return;
    }
    const controller = new AbortController();
    activeRun = { publicId: created.publicId, controller };
    void start(controller);
    return () => {
      // Only abort when the whole page is really going away.
      if (!finished.current && activeRun?.publicId === created.publicId) {
        controller.abort();
        activeRun = null;
      }
    };
  }, [created, start, attempt]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (!finished.current && state && state.phase !== 'done' && state.phase !== 'error') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [state]);

  const cancel = async () => {
    if (!created) return;
    setCancelling(true);
    try {
      activeRun?.controller.abort();
      await api(`/api/transfers/${created.publicId}/abort`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${created.uploadToken}` },
      });
    } catch {
      /* even if the abort call fails the reservation expires in 45 minutes */
    } finally {
      setCancelling(false);
      activeRun = null;
      router.replace('/upload');
    }
  };

  const retry = () => {
    if (!created) return;
    setFatal(null);
    setState(null);
    activeRun = null;
    setAttempt((value) => value + 1);
  };

  const totals = useMemo(() => {
    const files = state?.files ?? [];
    const total = state?.totalBytes ?? 0;
    const uploaded = state?.uploadedBytes ?? 0;
    const elapsed = Math.max(1, (Date.now() - startedAt.current) / 1000);
    const speed = uploaded > 0 ? uploaded / elapsed : 0;
    const remaining = Math.max(0, total - uploaded);
    const eta = speed > 0 ? remaining / speed : 0;
    return { total, uploaded, pct: total > 0 ? Math.min(100, (uploaded / total) * 100) : 0, speed, eta, files };
  }, [state]);

  if (!created) {
    return (
      <div className="shell">
        <div className="center-page">
          <div className="center-card card card-lg">
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <UploadIcon size={22} />
              </div>
              <h1 className="h2">No upload in progress</h1>
              <p className="lede" style={{ fontSize: '0.98rem' }}>
                This page only works while the browser still has the selected files in memory. Reloading clears them.
              </p>
            </div>
            <Link href="/upload" className="btn btn-block">
              Start a new transfer <ArrowRightIcon size={16} />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const phaseLabel =
    state?.phase === 'verifying'
      ? 'Verifying against object storage…'
      : state?.phase === 'done'
        ? 'Upload complete'
        : state?.phase === 'error'
          ? 'Upload interrupted'
          : 'Uploading directly to storage';

  return (
    <div className="shell" style={{ paddingTop: 'clamp(28px, 6vw, 52px)' }}>
      <div className="stack" style={{ gap: 24, maxWidth: 760, margin: '0 auto' }}>
        <header className="stack" style={{ gap: 12 }}>
          <div className="steps" aria-label="Upload steps">
            <span className="step">
              <span className="step-dot">
                <CheckIcon size={10} />
              </span>{' '}
              Select
            </span>
            <span className="step-divider" />
            <span className="step is-active">
              <span className="step-dot">2</span> Upload
            </span>
            <span className="step-divider" />
            <span className="step">
              <span className="step-dot">3</span> Share
            </span>
          </div>
          <h1 className="h2" style={{ fontSize: 'clamp(1.8rem, 4.4vw, 2.5rem)' }}>
            {phaseLabel}
          </h1>
          <p className="lede" style={{ fontSize: '0.98rem' }}>
            Bytes go straight from this browser to private object storage. They are stored as ordered segments and
            reassembled exactly on download — no conversion step exists.
          </p>
        </header>

        <div className="card card-lg">
          <div className="progress-shell" style={{ gap: 14 }}>
            <div className="row-between">
              <span className="storage-value" style={{ fontSize: 40 }}>
                {Math.round(totals.pct)}%
              </span>
              <span className="progress-value">
                <strong>{formatBytes(totals.uploaded)}</strong> of {formatBytes(totals.total)}
              </span>
            </div>
            <div className={`bar ${!state || state.phase === 'preparing' ? 'is-indeterminate' : ''}`}>
              <div className="bar-fill" style={{ width: `${Math.max(1.5, totals.pct)}%` }} />
            </div>
            <div className="row-between small">
              <span className="row" style={{ gap: 8 }}>
                {state?.phase === 'done' ? (
                  <span className="badge badge-ok">
                    <CheckIcon size={11} /> Complete
                  </span>
                ) : state?.phase === 'error' ? (
                  <span className="badge badge-danger">
                    <AlertIcon size={11} /> Interrupted
                  </span>
                ) : (
                  <>
                    <span className="spinner" /> {phaseLabel}
                  </>
                )}
              </span>
              <span>
                {totals.speed > 0 && state?.phase === 'uploading'
                  ? `${formatBytes(totals.speed)}/s · ${timeLeft(Date.now() + totals.eta * 1000)} left`
                  : `Expires in ${timeLeft(created.expiresAt)}`}
              </span>
            </div>
          </div>

          <div className="divider" style={{ margin: '18px 0' }} />

          <ul className="file-list">
            {created.files.map((file, index) => {
              const progress = totals.files[index];
              const filePct = progress && progress.size > 0 ? Math.min(100, (progress.uploaded / progress.size) * 100) : 0;
              return (
                <li className={`file-row ${progress?.status === 'error' ? 'is-error' : ''}`} key={file.id}>
                  <span className="file-glyph" aria-hidden>
                    {progress?.status === 'done' ? (
                      <CheckIcon size={15} />
                    ) : isImageFile({ name: file.name, type: file.mime }) ? (
                      <PhotoIcon size={15} />
                    ) : (
                      <VideoIcon size={15} />
                    )}
                  </span>
                  <span className="file-meta">
                    <span className="file-name truncate">{file.name}</span>
                    <span className="file-sub">
                      {formatBytes(progress?.uploaded ?? 0)} / {formatBytes(file.size)} · {file.chunkCount}{' '}
                      {file.chunkCount === 1 ? 'segment' : 'segments'}
                    </span>
                    <span className="bar" style={{ height: 4, marginTop: 6 }}>
                      <span
                        className="bar-fill"
                        style={{ width: `${progress?.status === 'done' ? 100 : Math.max(2, filePct)}%` }}
                      />
                    </span>
                  </span>
                  <span className="file-sub" style={{ minWidth: 44, textAlign: 'right' }}>
                    {progress?.status === 'done' ? '100%' : `${Math.round(filePct)}%`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        {fatal && (
          <div className="note note-danger" role="alert">
            <AlertIcon size={16} />
            <div className="stack" style={{ gap: 8 }}>
              <span>{fatal}</span>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={retry}>
                  <RefreshIcon size={14} /> Resume upload
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={cancel} disabled={cancelling}>
                  <XIcon size={14} /> {cancelling ? 'Cancelling…' : 'Cancel & release space'}
                </button>
              </div>
              <span className="small" style={{ color: 'inherit' }}>
                Uploaded segments are kept, so resuming only sends what is still missing. If you cancel, the reserved
                space is released immediately.
              </span>
            </div>
          </div>
        )}

        {!fatal && state?.phase === 'verifying' && (
          <div className="note" role="status">
            <ClockIcon size={16} />
            <span>
              The server is checking every stored segment exists at the exact expected size before the link goes live.
            </span>
          </div>
        )}

        {!fatal && (
          <div className="row-between">
            <button type="button" className="btn btn-quiet btn-sm" onClick={cancel} disabled={cancelling || state?.phase === 'done'}>
              <XIcon size={14} /> Cancel upload
            </button>
            <span className="small">Keep this tab open until it finishes.</span>
          </div>
        )}
      </div>
    </div>
  );
}
