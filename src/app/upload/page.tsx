'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  MAX_FILES_PER_TRANSFER,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_BYTES,
  MIN_PASSWORD_LENGTH,
  RETENTION_HOURS,
  availableBytes,
  formatBytes,
  isAcceptableMedia,
  isImageFile,
} from '@/lib/config';
import { ApiError, api, saveOwner } from '@/lib/api-client';
import { useUploadSession, type CreatedTransfer } from '@/components/upload-session';
import { AlertIcon, EyeIcon, EyeOffIcon, LockIcon, PhotoIcon, TrashIcon, UploadIcon, VideoIcon, XIcon } from '@/components/icons';

interface StatusResponse {
  configured: boolean;
  uploadsEnabled: boolean;
  maxTotalBytes: number;
  retentionHours: number;
  capacity: { maxBytes: number; storedBytes: number; reservedBytes: number; availableBytes: number } | null;
  message?: string;
}

export default function UploadPage() {
  const router = useRouter();
  const { files, addFiles, removeFile, clear, password, setPassword, setCreated } = useUploadSession();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [rejected, setRejected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; details?: Record<string, unknown> | null } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<StatusResponse>('/api/status')
      .then((data) => {
        if (!cancelled) setStatus(data);
      })
      .catch((err: ApiError) => {
        if (!cancelled) setStatusError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const totalBytes = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);
  const capacity = status?.capacity ?? null;
  const free = capacity ? availableBytes(capacity) : MAX_TOTAL_BYTES;
  const overUploadCap = totalBytes > MAX_UPLOAD_BYTES;
  const overLimit = totalBytes > free || overUploadCap;
  const overCount = files.length > MAX_FILES_PER_TRANSFER;
  const passwordTooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;

  const canSubmit =
    files.length > 0 &&
    !overLimit &&
    !overCount &&
    password.length >= MIN_PASSWORD_LENGTH &&
    !submitting &&
    (status?.configured ?? false);

  const handleFiles = useCallback(
    (incoming: FileList | File[] | null) => {
      if (!incoming) return;
      const list = Array.from(incoming);
      const accepted: File[] = [];
      const problems: string[] = [];
      for (const file of list) {
        if (!isAcceptableMedia({ name: file.name, type: file.type })) {
          problems.push(`${file.name} is not a supported video or photo format`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          problems.push(`${file.name} is larger than the ${formatBytes(MAX_FILE_BYTES)} single-file limit`);
          continue;
        }
        accepted.push(file);
      }
      setRejected(problems);
      if (accepted.length) addFiles(accepted);
      setError(null);
    },
    [addFiles],
  );

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const created = await api<CreatedTransfer>('/api/transfers', {
        json: {
          files: files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
          password,
        },
      });
      setCreated(created);
      saveOwner({
        uploadToken: created.uploadToken,
        password,
        publicId: created.publicId,
        expiresAt: created.expiresAt,
        createdAt: new Date().toISOString(),
      });
      router.push('/upload/progress');
    } catch (err) {
      const apiError = err as ApiError;
      setError({
        message: apiError.message ?? 'Could not start this transfer.',
        code: apiError.code,
        details: apiError.details ?? null,
      });
      setSubmitting(false);
    }
  };

  return (
    <div className="shell" style={{ paddingTop: 'clamp(28px, 6vw, 52px)' }}>
      <div className="stack" style={{ gap: 26 }}>
        <header className="stack" style={{ gap: 14, maxWidth: 720 }}>
          <div className="steps" aria-label="Upload steps">
            <span className="step is-active">
              <span className="step-dot">1</span> Select
            </span>
            <span className="step-divider" />
            <span className="step">
              <span className="step-dot">2</span> Upload
            </span>
            <span className="step-divider" />
            <span className="step">
              <span className="step-dot">3</span> Share
            </span>
          </div>
          <h1 className="h2" style={{ fontSize: 'clamp(1.9rem, 4.6vw, 2.8rem)' }}>
            Choose the originals
          </h1>
          <p className="lede" style={{ fontSize: '1rem' }}>
            Straight from Photos or Files. BlazeZoneX stores exactly the bytes you selected — nothing is transcoded.
          </p>
        </header>

        <div className="upload-layout">
          <div className="stack upload-main">
            <div
              className={`dropzone ${dragOver ? 'is-over' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                handleFiles(event.dataTransfer?.files ?? null);
              }}
            >
              <div className="dropzone-icon" aria-hidden>
                <UploadIcon size={20} />
              </div>
              <div className="stack" style={{ gap: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 15 }}>Select videos & photos</span>
                <span className="small">
                  MOV · MP4 · HEVC · HDR · JPEG · HEIC · PNG — up to {MAX_FILES_PER_TRANSFER} files,{' '}
                  {formatBytes(MAX_UPLOAD_BYTES)} per transfer, {formatBytes(MAX_FILE_BYTES)} per file
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => inputRef.current?.click()}
                aria-label="Open file picker"
              >
                Browse files
              </button>
              <input
                ref={inputRef}
                type="file"
                accept="video/*,image/*,.mov,.mp4,.m4v,.hevc,.jpg,.jpeg,.png,.heic,.heif,.webp,.gif,.avif"
                multiple
                onChange={(event) => {
                  handleFiles(event.target.files);
                  event.target.value = '';
                }}
                aria-label="Video and photo files"
              />
            </div>

            {rejected.length > 0 && (
              <div className="note note-warn" role="alert">
                <AlertIcon size={16} />
                <div className="stack" style={{ gap: 4 }}>
                  {rejected.map((problem) => (
                    <span key={problem}>{problem}</span>
                  ))}
                </div>
              </div>
            )}

            {files.length > 0 && (
              <div className="card">
                <div className="row-between" style={{ marginBottom: 12 }}>
                  <span className="eyebrow">
                    {files.length} {files.length === 1 ? 'file' : 'files'} selected
                  </span>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={clear}>
                    Clear all
                  </button>
                </div>
                <ul className="file-list">
                  {files.map((file, index) => (
                    <li className="file-row" key={`${file.name}-${file.size}-${index}`}>
                      <span className="file-glyph" aria-hidden>
                        {isImageFile({ name: file.name, type: file.type }) ? (
                          <PhotoIcon size={16} />
                        ) : (
                          <VideoIcon size={16} />
                        )}
                      </span>
                      <span className="file-meta">
                        <span className="file-name truncate">{file.name}</span>
                        <span className="file-sub">
                          {formatBytes(file.size)} · original, unmodified
                        </span>
                      </span>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => removeFile(index)}
                        aria-label={`Remove ${file.name}`}
                      >
                        <XIcon size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="divider" style={{ margin: '14px 0 12px' }} />
                <div className="kv">
                  <span>Total</span>
                  <strong className={overLimit ? '' : ''} style={overLimit ? { color: 'var(--danger)' } : undefined}>
                    {formatBytes(totalBytes)}
                  </strong>
                </div>
              </div>
            )}

            {error && (
              <div className="note note-danger" role="alert">
                <AlertIcon size={16} />
                <div className="stack" style={{ gap: 4 }}>
                  <span>{error.message}</span>
                  {error.code === 'capacity_exceeded' && (
                    <span className="small" style={{ color: 'inherit' }}>
                      Storage frees up as transfers expire ({RETENTION_HOURS} h) or recipients confirm their download
                      — confirm on the other device to reclaim the space immediately.
                    </span>
                  )}
                  {error.code === 'upload_too_large' && (
                    <span className="small" style={{ color: 'inherit' }}>
                      One transfer is capped at {formatBytes(MAX_UPLOAD_BYTES)} so downloads stay in the free tier. Split the
                      clips into two transfers, or compress the source before sending.
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          <aside className="stack upload-aside">
            <div className="card upload-space">
              <span className="eyebrow">Available space</span>
              <div className="storage-stat" style={{ marginTop: 8 }}>
                <span className="storage-value" style={{ fontSize: 26 }}>
                  {formatBytes(free, { precise: true })}
                </span>
              </div>
              <div className="meter" style={{ marginTop: 12 }}>
                <div
                  className="meter-fill"
                  style={{ width: `${capacity ? Math.max(2, Math.min(100, (totalBytes / Math.max(free, 1)) * 100)) : 2}%` }}
                />
              </div>
              <p className="small" style={{ marginTop: 10, marginBottom: 0 }}>
                {statusError
                  ? statusError
                  : status?.configured === false
                    ? status.message ?? 'Storage not connected yet.'
                    : `This transfer needs ${formatBytes(totalBytes)}. ${formatBytes(MAX_UPLOAD_BYTES)} per transfer; ${formatBytes(free)} free right now.`}
              </p>
            </div>

            <div className="card upload-password">
              <div className="row" style={{ marginBottom: 10 }}>
                <LockIcon size={15} />
                <span className="eyebrow" style={{ marginBottom: 0 }}>
                  Password required
                </span>
              </div>
              <div className="field">
                <label className="sr-only" htmlFor="transfer-password">
                  Transfer password
                </label>
                <div className="input-row">
                  <input
                    id="transfer-password"
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    autoComplete="new-password"
                    placeholder="Minimum 6 characters"
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className="input-action"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                  </button>
                </div>
                <p className="small" style={{ margin: 0 }}>
                  Share it separately — anyone with both the link and the password can download.
                </p>
              </div>
            </div>

            <button type="button" className="btn btn-block btn-lg upload-submit" disabled={!canSubmit} onClick={submit}>
              {submitting ? (
                <>
                  <span className="spinner" /> Reserving space…
                </>
              ) : (
                <>
                  <UploadIcon size={17} /> Create transfer
                </>
              )}
            </button>

            {(overLimit || overCount || passwordTooShort) && (
              <div className="note note-warn upload-hint" role="status">
                <AlertIcon size={16} />
                <div className="stack" style={{ gap: 4 }}>
                  {overUploadCap && (
                    <span>Too large for one transfer: the cap is {formatBytes(MAX_UPLOAD_BYTES)}. Send these files in two transfers.</span>
                  )}
                  {!overUploadCap && overLimit && (
                    <span>Not enough free space right now: {formatBytes(free)} available. Confirm a finished transfer on your other device to free it instantly.</span>
                  )}
                  {overCount && <span>Maximum {MAX_FILES_PER_TRANSFER} files per transfer.</span>}
                  {passwordTooShort && <span>Password must be at least {MIN_PASSWORD_LENGTH} characters.</span>}
                </div>
              </div>
            )}

            <p className="small upload-back" style={{ textAlign: 'center', margin: 0 }}>
              <Link href="/" style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>
                Back to home
              </Link>
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
}
