import Link from 'next/link';
import { MAX_TOTAL_BYTES, RETENTION_HOURS, availableBytes, formatBytes } from '@/lib/config';
import { getCapacity } from '@/lib/transfers';
import { serverEnv } from '@/lib/env';
import type { CapacitySnapshot } from '@/lib/db';
import {
  ArrowRightIcon,
  ClockIcon,
  DownloadIcon,
  GaugeIcon,
  LockIcon,
  ShieldIcon,
  UploadIcon,
  VideoIcon,
} from '@/components/icons';

export const dynamic = 'force-dynamic';

async function loadCapacity(): Promise<{ capacity: CapacitySnapshot | null; error: string | null; configured: boolean }> {
  if (!serverEnv.isConfigured) {
    return { capacity: null, error: 'Storage is not connected yet.', configured: false };
  }
  try {
    return { capacity: await getCapacity(), error: null, configured: true };
  } catch {
    return { capacity: null, error: 'Live storage status is temporarily unavailable.', configured: true };
  }
}

export default async function HomePage() {
  const { capacity, error } = await loadCapacity();
  const max = capacity?.maxBytes ?? MAX_TOTAL_BYTES;
  const free = capacity ? availableBytes(capacity) : null;
  const stored = capacity?.storedBytes ?? 0;
  const reserved = capacity?.reservedBytes ?? 0;
  const usedPct = capacity ? Math.min(100, ((stored + reserved) / max) * 100) : 0;

  return (
    <div className="shell">
      <section className="hero">
        <div className="hero-grid">
          <div className="hero-copy">
            <span className="eyebrow reveal" style={{ '--delay': '0ms' } as React.CSSProperties}>
              <span className={`live-dot ${capacity ? '' : 'is-idle'}`} />
              Zero-cost · original-quality transfer
            </span>
            <h1 className="display reveal" style={{ '--delay': '60ms' } as React.CSSProperties}>
              Your clips.
              <br />
              Full quality.
              <br />
              <em>No compromise.</em>
            </h1>
            <p className="lede reveal" style={{ '--delay': '120ms' } as React.CSSProperties}>
              Send the original recording from your iPhone to an Android phone — byte for byte. No compression, no
              HEVC-to-H.264 conversion, no HDR stripping. Wrap it in a password, share a link, and it deletes itself
              after {RETENTION_HOURS} hours.
            </p>
            <div className="hero-actions reveal" style={{ '--delay': '180ms' } as React.CSSProperties}>
              <Link href="/upload" className="btn btn-lg">
                <UploadIcon size={17} /> Upload videos
              </Link>
              <Link href="#how" className="btn btn-ghost btn-lg">
                How it works <ArrowRightIcon size={16} />
              </Link>
            </div>
            <div className="chips reveal" style={{ '--delay': '240ms' } as React.CSSProperties}>
              <span className="chip chip-strong">MOV</span>
              <span className="chip chip-strong">MP4</span>
              <span className="chip">HEVC / H.265</span>
              <span className="chip">H.264</span>
              <span className="chip">10-bit HDR</span>
              <span className="chip">4K / 60 fps</span>
            </div>
          </div>

          <aside className="card card-lg reveal" style={{ '--delay': '140ms' } as React.CSSProperties} aria-label="Storage">
            <div className="row-between" style={{ marginBottom: 18 }}>
              <span className="eyebrow">Live storage</span>
              <span className="badge">
                <span className={`live-dot ${capacity ? '' : 'is-idle'}`} />
                {capacity ? 'Accounting live' : 'Offline'}
              </span>
            </div>

            <div className="storage-stat">
              <span className="storage-value">{free === null ? '—' : formatBytes(free, { precise: true })}</span>
              <span className="storage-unit">available now</span>
            </div>

            <div className="progress-shell" style={{ marginTop: 18 }}>
              <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)}>
                <div className={`meter-fill ${usedPct > 85 ? 'is-warn' : ''}`} style={{ width: `${Math.max(2, usedPct)}%` }} />
              </div>
              <div className="row-between small">
                <span>
                  {formatBytes(stored + reserved)} of {formatBytes(max)} in use
                </span>
                <span>{max === MAX_TOTAL_BYTES ? '400 MB ceiling' : formatBytes(max)}</span>
              </div>
            </div>

            <div className="divider" style={{ margin: '18px 0' }} />

            <div className="stack" style={{ gap: 10 }}>
              <div className="kv">
                <span>Files in storage</span>
                <strong>{formatBytes(stored)}</strong>
              </div>
              <div className="kv">
                <span>Reserved for live uploads</span>
                <strong>{formatBytes(reserved)}</strong>
              </div>
              <div className="kv">
                <span>Automatic deletion</span>
                <strong>{RETENTION_HOURS} hours</strong>
              </div>
            </div>

            {error ? (
              <div className="note note-warn" style={{ marginTop: 16 }} role="status">
                <ClockIcon size={16} />
                <span>{error} Uploads are paused until the connection is restored.</span>
              </div>
            ) : (
              <p className="small" style={{ marginTop: 16, marginBottom: 0 }}>
                Space is reserved the moment an upload starts, so two people can never overshoot the {formatBytes(MAX_TOTAL_BYTES)} limit.
              </p>
            )}
          </aside>
        </div>
      </section>

      <section className="section" id="how">
        <div className="section-head">
          <span className="eyebrow">How it works</span>
          <h2 className="h2">Three steps. Nothing re-encoded.</h2>
        </div>
        <div className="grid-3">
          {[
            {
              step: '01',
              title: 'Pick the originals',
              body: 'Choose the MOV, MP4 or HEVC clip straight from Photos or Files. ClipBridge reads the bytes and never touches the codec.',
              icon: <VideoIcon size={16} />,
            },
            {
              step: '02',
              title: 'Add a password',
              body: 'We reserve the exact space, mint short-lived signed URLs, and upload straight from your browser to private object storage.',
              icon: <UploadIcon size={16} />,
            },
            {
              step: '03',
              title: 'Share the link',
              body: 'Your friend opens the link on Android, types the password, downloads the untouched file, and confirms so the space is recycled.',
              icon: <DownloadIcon size={16} />,
            },
          ].map((item, index) => (
            <div key={item.step} className="card card-interactive reveal" style={{ '--delay': `${index * 80}ms` } as React.CSSProperties}>
              <div className="card-icon" aria-hidden>
                {item.icon}
              </div>
              <span className="eyebrow" style={{ marginBottom: 8, display: 'inline-flex' }}>
                Step {item.step}
              </span>
              <h3 className="card-title">{item.title}</h3>
              <p className="card-body">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="limits">
        <div className="section-head">
          <span className="eyebrow">Built for originals</span>
          <h2 className="h2">What you get — and what you never lose.</h2>
        </div>
        <div className="grid-2">
          {[
            {
              title: 'Byte-for-byte originals',
              body: 'No transcode pipeline exists in this product. Files are cut into stored segments only because the free tier caps a single object; the download is reassembled in order and verified with SHA-256.',
              icon: <ShieldIcon size={16} />,
            },
            {
              title: '400 MB live storage',
              body: 'Every upload reserves its exact size before a single byte is sent, and additions are rejected once the ceiling is reached. The ledger lives in Postgres with row-level locking.',
              icon: <GaugeIcon size={16} />,
            },
            {
              title: 'Password-protected links',
              body: 'Transfers are unlocked with a password hashed using scrypt. Download URLs are signed, short-lived, and scoped to one stored segment at a time.',
              icon: <LockIcon size={16} />,
            },
            {
              title: `${RETENTION_HOURS}-hour self-destruct`,
              body: 'Links expire and the objects are deleted by a scheduled sweep. Recipients can also confirm a successful download to recycle the space instantly.',
              icon: <ClockIcon size={16} />,
            },
          ].map((item, index) => (
            <div key={item.title} className="card card-interactive reveal" style={{ '--delay': `${index * 70}ms` } as React.CSSProperties}>
              <div className="card-icon" aria-hidden>
                {item.icon}
              </div>
              <h3 className="card-title">{item.title}</h3>
              <p className="card-body">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section">
        <div className="card card-lg" style={{ display: 'flex', flexWrap: 'wrap', gap: 22, alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="stack" style={{ gap: 8, maxWidth: 560 }}>
            <span className="eyebrow">Ready when you are</span>
            <h2 className="h2">Send the file exactly as your phone recorded it.</h2>
            <p className="small">
              Free storage is finite, so ClipBridge stays honest about it: {formatBytes(MAX_TOTAL_BYTES)} of live space,
              recycled every {RETENTION_HOURS} hours, no paid tier to upgrade into.
            </p>
          </div>
          <Link href="/upload" className="btn btn-lg">
            <UploadIcon size={17} /> Start a transfer
          </Link>
        </div>
      </section>
    </div>
  );
}
