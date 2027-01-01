'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RETENTION_HOURS, formatBytes, isImageFile } from '@/lib/config';
import { timeLeft, shortHash } from '@/lib/format';
import { ApiError, api, copyText, forgetOwner, readOwner, type OwnerRecord } from '@/lib/api-client';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  PhotoIcon,
  ShieldIcon,
  TrashIcon,
  VideoIcon,
} from '@/components/icons';

interface Summary {
  publicId: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  totalBytes: number;
  deleteReason: string | null;
  recipientConfirmedAt: string | null;
  files: Array<{ id: string; name: string; size: number; mime: string; sha256: string | null; status: string }>;
}

export function SentView({ publicId }: { publicId: string }) {
  const router = useRouter();
  const [owner, setOwner] = useState<OwnerRecord | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setOwner(readOwner(publicId));
    setOrigin(window.location.origin);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [publicId]);

  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    api<Summary>(`/api/transfers/${publicId}`, { headers: { Authorization: `Bearer ${owner.uploadToken}` } })
      .then((data) => {
        if (!cancelled) setSummary(data);
      })
      .catch((err: ApiError) => {
        if (!cancelled && err.code === 'not_found') setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, publicId]);

  const shareUrl = useMemo(() => (origin ? `${origin}/t/${publicId}` : `/t/${publicId}`), [origin, publicId]);

  const copy = useCallback(async (value: string, key: string) => {
    const ok = await copyText(value);
    if (ok) {
      setCopied(key);
      setTimeout(() => setCopied((current) => (current === key ? null : current)), 1800);
    }
  }, []);

  const removeNow = async () => {
    if (!owner) return;
    setDeleting(true);
    setError(null);
    try {
      await api(`/api/transfers/${publicId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner.uploadToken}` },
      });
      forgetOwner(publicId);
      router.replace('/expired?reason=deleted');
    } catch (err) {
      setError((err as ApiError).message ?? 'Could not delete this transfer.');
      setDeleting(false);
    }
  };

  if (!owner) {
    return (
      <div className="shell">
        <div className="center-page">
          <div className="center-card card card-lg">
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <LockIcon size={22} />
              </div>
              <h1 className="h2">This browser does not hold the key</h1>
              <p className="lede" style={{ fontSize: '0.98rem' }}>
                The management data (password and delete key) is stored only in the browser that created the transfer.
                The link still works for whoever you share it with.
              </p>
            </div>
            <div className="copy-row">
              <code>{shareUrl}</code>
              <button type="button" className="icon-btn" onClick={() => copy(shareUrl, 'link')} aria-label="Copy link">
                {copied === 'link' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              </button>
            </div>
            <Link href="/upload" className="btn btn-block">
              Start a new transfer <ArrowRightIcon size={16} />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const remaining = timeLeft(owner.expiresAt, now);
  const expired = remaining === 'expired';
  const files = summary?.files ?? [];

  return (
    <div className="shell" style={{ paddingTop: 'clamp(26px, 6vw, 50px)' }}>
      <div className="stack" style={{ gap: 22, maxWidth: 780, margin: '0 auto' }}>
        <header className="stack" style={{ gap: 12 }}>
          <span className="badge badge-ok">
            <CheckIcon size={11} /> Transfer ready
          </span>
          <h1 className="h2" style={{ fontSize: 'clamp(1.9rem, 4.6vw, 2.7rem)' }}>
            Your link is live{expired ? ' — until it expired' : ''}
          </h1>
          <p className="lede" style={{ fontSize: '1rem' }}>
            Share the link and the password separately. Everything is deleted automatically in {RETENTION_HOURS} hours.
          </p>
        </header>

        <div className="card card-lg stack" style={{ gap: 16 }}>
          <div className="stack" style={{ gap: 8 }}>
            <span className="eyebrow">Private link</span>
            <div className="copy-row">
              <code>{shareUrl}</code>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => copy(shareUrl, 'link')}
                aria-label="Copy private link"
              >
                {copied === 'link' ? (
                  <>
                    <CheckIcon size={14} /> Copied
                  </>
                ) : (
                  <>
                    <CopyIcon size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="stack" style={{ gap: 8 }}>
            <span className="eyebrow">Password</span>
            <div className="copy-row">
              <code>{showPassword ? owner.password : '•'.repeat(Math.max(8, owner.password.length))}</code>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => copy(owner.password, 'password')}
                aria-label="Copy password"
              >
                {copied === 'password' ? (
                  <>
                    <CheckIcon size={14} /> Copied
                  </>
                ) : (
                  <>
                    <CopyIcon size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="divider" />

          <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <span className="row" style={{ gap: 8 }}>
              <ClockIcon size={15} />
              <span className="small" style={{ color: 'var(--muted)' }}>
                {expired ? 'Expired — files are being recycled' : `Deletes in ${remaining}`}
              </span>
            </span>
            <span className="small">
              {files.length} {files.length === 1 ? 'file' : 'files'} · {formatBytes(summary?.totalBytes ?? 0)}
            </span>
          </div>

          {files.length > 0 && (
            <ul className="file-list">
              {files.map((file) => (
                <li className="file-row" key={file.id}>
                  <span className="file-glyph" aria-hidden>
                    {isImageFile({ name: file.name, type: file.mime }) ? (
                      <PhotoIcon size={15} />
                    ) : (
                      <VideoIcon size={15} />
                    )}
                  </span>
                  <span className="file-meta">
                    <span className="file-name truncate">{file.name}</span>
                    <span className="file-sub">
                      {formatBytes(file.size)} · SHA-256 per segment {file.sha256 ? `· ${shortHash(file.sha256)}` : '· recorded'}
                    </span>
                  </span>
                  <span className={`badge ${file.status === 'verified' ? 'badge-ok' : ''}`}>
                    {file.status === 'verified' ? 'Verified' : file.status}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="grid-2" style={{ gap: 10 }}>
            <button type="button" className="btn btn-ghost" onClick={() => copy(`${shareUrl} · ${owner.password}`, 'both')}>
              {copied === 'both' ? (
                <>
                  <CheckIcon size={15} /> Copied
                </>
              ) : (
                <>
                  <CopyIcon size={15} /> Copy link + password
                </>
              )}
            </button>
            <button type="button" className="btn btn-danger" onClick={removeNow} disabled={deleting}>
              <TrashIcon size={15} /> {deleting ? 'Deleting…' : 'Delete now'}
            </button>
          </div>

          {error && (
            <div className="note note-danger" role="alert">
              <AlertIcon size={16} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="note">
          <ShieldIcon size={16} />
          <span>
            Deletion happens when a recipient confirms the download, when you delete it here, or when the 12-hour timer
            ends — whichever comes first. Free space is released only after object storage confirms removal, and it is
            immediately reusable for the next transfer.
          </span>
        </div>

        <Link href={`/t/${publicId}`} className="btn btn-quiet btn-sm" style={{ alignSelf: 'flex-start' }}>
          Open the recipient view <ArrowRightIcon size={14} />
        </Link>
      </div>
    </div>
  );
}
