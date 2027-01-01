'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RETENTION_HOURS, formatBytes, isImageFile } from '@/lib/config';
import { timeLeft, shortHash } from '@/lib/format';
import { ApiError, api, clearGrant, copyText, readGrant, saveGrant } from '@/lib/api-client';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  PhotoIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  VideoIcon,
} from '@/components/icons';

interface Peek {
  publicId: string;
  status: string;
  fileCount: number;
  totalBytes: number;
  expiresAt: string;
  createdAt: string;
  recipientConfirmedAt: string | null;
  ready: boolean;
}

interface TransferFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string | null;
}

interface SessionResponse {
  grantExpiresAt: string;
  expiresAt: string;
  createdAt: string;
  files: TransferFile[];
  totalBytes: number;
}

interface UnlockResponse extends SessionResponse {
  grant: string;
}

export function TransferView({ publicId }: { publicId: string }) {
  const router = useRouter();
  const [peek, setPeek] = useState<Peek | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [password, setPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [allDeleted, setAllDeleted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const loadPeek = useCallback(async () => {
    try {
      const data = await api<Peek>(`/api/transfers/${publicId}/peek`);
      setPeek(data);
      return data;
    } catch (err) {
      const apiError = err as ApiError;
      setError(apiError.message);
      return null;
    }
  }, [publicId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const grant = readGrant(publicId);
      if (grant) {
        try {
          const data = await api<SessionResponse>(`/api/transfers/${publicId}/session`, {
            method: 'POST',
            headers: { 'x-clipbridge-grant': grant },
          });
          if (!cancelled) {
            setSession(data);
            return;
          }
        } catch {
          if (!cancelled) clearGrant(publicId);
        }
      }
      if (!cancelled) await loadPeek();
    })();
    return () => {
      cancelled = true;
    };
  }, [publicId, loadPeek]);

  const unlock = async () => {
    if (!password) return;
    setUnlocking(true);
    setError(null);
    setNotice(null);
    try {
      const data = await api<UnlockResponse>(`/api/transfers/${publicId}/unlock`, { json: { password } });
      saveGrant(publicId, data.grant);
      setSession(data);
      setPassword('');
    } catch (err) {
      const apiError = err as ApiError;
      setError(apiError.message);
      if (apiError.code === 'expired' || apiError.code === 'not_found') {
        await loadPeek();
      }
    } finally {
      setUnlocking(false);
    }
  };

  const confirmFiles = async (fileIds: string[], key: string) => {
    const grant = readGrant(publicId);
    if (!grant) {
      setError('Your download session expired. Enter the password again to confirm.');
      return;
    }
    setConfirming(key);
    setError(null);
    try {
      const result = await api<{ deletedFiles: string[]; remainingFiles: number; transferDeleted: boolean }>(
        `/api/transfers/${publicId}/confirm`,
        { json: { fileIds }, headers: { 'x-clipbridge-grant': grant } },
      );
      if (result.transferDeleted) {
        setAllDeleted(true);
        setSession(null);
        clearGrant(publicId);
      } else if (session) {
        const remaining = session.files.filter((file) => !result.deletedFiles.includes(file.id));
        setSession({ ...session, files: remaining, totalBytes: remaining.reduce((sum, file) => sum + file.size, 0) });
        setNotice('Those files were deleted from storage and the space is free again.');
      }
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setConfirming(null);
    }
  };

  const copy = async (value: string, key: string) => {
    if (await copyText(value)) {
      setCopied(key);
      setTimeout(() => setCopied((current) => (current === key ? null : current)), 1600);
    }
  };

  const expired = allDeleted || peek?.status === 'expired' || (peek && !peek.ready && peek.status !== 'uploading') || false;
  const expiresIn = session ? timeLeft(session.expiresAt, now) : peek ? timeLeft(peek.expiresAt, now) : '—';

  const header = useMemo(() => {
    if (session) {
      return {
        title: session.files.length === 1 ? 'Your original clip' : `${session.files.length} original clips`,
        sub: `${formatBytes(session.totalBytes)} · untouched originals, ready to download.`,
      };
    }
    if (expired) {
      return { title: 'This link has expired', sub: 'The files were deleted and the storage was recycled.' };
    }
    return {
      title: 'A transfer is waiting',
      sub: peek
        ? `${peek.fileCount} ${peek.fileCount === 1 ? 'file' : 'files'} · ${formatBytes(peek.totalBytes)} · deletes in ${expiresIn}`
        : 'Enter the password to view the files.',
    };
  }, [session, expired, peek, expiresIn]);

  if (allDeleted) {
    return (
      <div className="shell">
        <div className="center-page">
          <div className="center-card card card-lg">
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <CheckIcon size={22} />
              </div>
              <h1 className="h2">Deleted. Space recycled.</h1>
              <p className="lede" style={{ fontSize: '0.98rem' }}>
                Thanks for confirming. Every stored segment of this transfer has been removed and that space is
                available again for the next transfer.
              </p>
            </div>
            <Link href="/" className="btn btn-block">
              Back to BlazeZoneX <ArrowRightIcon size={16} />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (expired) {
    return (
      <div className="shell">
        <div className="center-page">
          <div className="center-card card card-lg">
            <div className="center-head">
              <div className="hero-mark" aria-hidden>
                <ClockIcon size={22} />
              </div>
              <h1 className="h2">This link has expired</h1>
              <p className="lede" style={{ fontSize: '0.98rem' }}>
                BlazeZoneX keeps originals for {RETENTION_HOURS} hours (or until the recipient confirms the download).
                After that the files are deleted permanently — nothing is kept in a hidden copy.
              </p>
            </div>
            <div className="note">
              <ShieldIcon size={16} />
              <span>Ask the sender to create a new transfer — it takes about a minute.</span>
            </div>
            <Link href="/" className="btn btn-block">
              Go to BlazeZoneX <ArrowRightIcon size={16} />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shell" style={{ paddingTop: 'clamp(26px, 6vw, 52px)' }}>
      <div className="stack" style={{ gap: 22, maxWidth: 720, margin: '0 auto' }}>
        <header className="stack" style={{ gap: 10 }}>
          <span className="eyebrow">
            <LockIcon size={12} /> Private transfer
          </span>
          <h1 className="h2" style={{ fontSize: 'clamp(1.8rem, 4.4vw, 2.6rem)' }}>
            {header.title}
          </h1>
          <p className="lede" style={{ fontSize: '0.98rem' }}>
            {header.sub}
          </p>
        </header>

        {!session && (
          <div className="card card-lg stack" style={{ gap: 16 }}>
            <div className="field">
              <label className="label" htmlFor="transfer-password">
                Transfer password
              </label>
              <input
                id="transfer-password"
                className="input"
                type="password"
                value={password}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Ask the sender for the password"
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void unlock();
                }}
              />
            </div>
            <button type="button" className="btn btn-lg btn-block" onClick={unlock} disabled={unlocking || !password}>
              {unlocking ? (
                <>
                  <span className="spinner" /> Unlocking…
                </>
              ) : (
                <>
                  <LockIcon size={16} /> Unlock files
                </>
              )}
            </button>
            {error && (
              <div className="note note-danger" role="alert">
                <AlertIcon size={16} />
                <span>{error}</span>
              </div>
            )}
            <div className="row-between small">
              <span>Passwords are hashed with scrypt — we cannot read yours.</span>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  setError(null);
                  void loadPeek();
                }}
              >
                <RefreshIcon size={13} /> Refresh
              </button>
            </div>
          </div>
        )}

        {session && (
          <>
            <div className="card card-lg stack" style={{ gap: 14 }}>
              <div className="row-between">
                <span className="eyebrow">Files</span>
                <span className="badge">
                  <ClockIcon size={11} /> {expiresIn === 'expired' ? 'expired' : `${expiresIn} left`}
                </span>
              </div>

              <ul className="file-list">
                {session.files.map((file) => (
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
                        {formatBytes(file.size)} · {file.mime}
                        {file.sha256 ? ` · ${shortHash(file.sha256)}` : ''}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => router.push(`/t/${publicId}/download/${file.id}`)}
                    >
                      <DownloadIcon size={14} /> Download
                    </button>
                  </li>
                ))}
              </ul>

              <div className="note">
                <ShieldIcon size={16} />
                <span>
                  Downloads are reassembled in order and every 32 MB segment is checked against its recorded SHA-256
                  before it is written. If anything mismatches, the download aborts instead of saving a damaged file.
                </span>
              </div>

              <div className="grid-2" style={{ gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => copy(session.files.map((file) => file.name).join(', '), 'names')}
                >
                  {copied === 'names' ? <CheckIcon size={15} /> : <CopyIcon size={15} />} Copy file names
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => confirmFiles(session.files.map((file) => file.id), 'all')}
                  disabled={confirming !== null}
                >
                  <TrashIcon size={15} /> {confirming === 'all' ? 'Deleting…' : 'I have them — delete now'}
                </button>
              </div>

              {notice && (
                <div className="note note-ok" role="status">
                  <CheckIcon size={16} />
                  <span>{notice}</span>
                </div>
              )}

              {error && (
                <div className="note note-danger" role="alert">
                  <AlertIcon size={16} />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <p className="small" style={{ textAlign: 'center', margin: 0 }}>
              Nothing is deleted just because a download started — only when you confirm, or when the timer runs out.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
