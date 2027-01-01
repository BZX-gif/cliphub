import Link from 'next/link';
import { MAX_TOTAL_BYTES, RETENTION_HOURS, availableBytes, formatBytes } from '@/lib/config';
import { getCapacity } from '@/lib/transfers';
import { serverEnv } from '@/lib/env';
import type { CapacitySnapshot } from '@/lib/db';
import { CodeFlowers } from '@/components/code-flowers';
import { ArrowRightIcon, ClockIcon, UploadIcon } from '@/components/icons';

export const dynamic = 'force-dynamic';

async function loadCapacity(): Promise<{ capacity: CapacitySnapshot | null; error: string | null }> {
  if (!serverEnv.isConfigured) {
    return { capacity: null, error: 'Storage is not connected yet.' };
  }
  try {
    return { capacity: await getCapacity(), error: null };
  } catch {
    return { capacity: null, error: 'Live storage status is temporarily unavailable.' };
  }
}

export default async function HomePage() {
  const { capacity, error } = await loadCapacity();
  const max = capacity?.maxBytes ?? MAX_TOTAL_BYTES;
  const free = capacity ? availableBytes(capacity) : null;
  const used = (capacity?.storedBytes ?? 0) + (capacity?.reservedBytes ?? 0);
  const usedPct = capacity ? Math.min(100, (used / max) * 100) : 0;

  return (
    <div className="bz">
      <CodeFlowers className="bz-canvas" />

      <section className="bz-stage">
        <div className="bz-inner">
          <span className="bz-eyebrow reveal">
            <span className={`live-dot ${capacity ? '' : 'is-idle'}`} />
            {capacity ? 'live · original quality' : 'offline'}
          </span>

          <h1 className="bz-wordmark reveal" aria-label="BlazeZoneX" style={{ '--delay': '60ms' } as React.CSSProperties}>
            <span className="bz-word">Blaze</span>
            <span className="bz-word bz-word-thin">Zone</span>
            <span className="bz-x">X</span>
          </h1>

          <p className="bz-tagline reveal" style={{ '--delay': '120ms' } as React.CSSProperties}>
            Your clips & photos. Full quality. No compromise.
          </p>

          <div className="bz-actions reveal" style={{ '--delay': '180ms' } as React.CSSProperties}>
            <Link href="/upload" className="btn btn-lg bz-cta">
              <UploadIcon size={17} /> Send clips & photos
            </Link>
          </div>

          <div className="bz-meter reveal" style={{ '--delay': '240ms' } as React.CSSProperties}>
            <div className="bz-meter-row">
              <span className="bz-meter-value">{free === null ? '—' : formatBytes(free, { precise: true })}</span>
              <span className="bz-meter-label">
                free of {formatBytes(max)}
                <br />
                <span className="bz-dim">
                  deletes itself in {RETENTION_HOURS} h
                  <span className="bz-sep"> · </span>
                  SHA-256 verified
                </span>
              </span>
            </div>

            <div
              className="meter"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(usedPct)}
              aria-label="Live storage in use"
            >
              <div className={`meter-fill ${usedPct > 85 ? 'is-warn' : ''}`} style={{ width: `${Math.max(2, usedPct)}%` }} />
            </div>

            {error ? (
              <span className="bz-note" role="status">
                <ClockIcon size={13} /> {error} Uploads are paused until it is back.
              </span>
            ) : (
              <span className="bz-note">
                <ArrowRightIcon size={13} /> Private link, password protected, {formatBytes(MAX_TOTAL_BYTES)} live ceiling — space is
                reusable once you confirm a transfer.
              </span>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
