import type { Metadata } from 'next';
import Link from 'next/link';
import { RETENTION_HOURS, MAX_TOTAL_BYTES, formatBytes } from '@/lib/config';
import { ArrowRightIcon, ClockIcon, ShieldIcon, TrashIcon, UploadIcon } from '@/components/icons';

export const metadata: Metadata = {
  title: 'Transfer expired',
  robots: { index: false, follow: false },
};

export default async function ExpiredPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  const deleted = reason === 'deleted';

  return (
    <div className="shell">
      <div className="center-page">
        <div className="center-card card card-lg">
          <div className="center-head">
            <div className="hero-mark" aria-hidden>
              {deleted ? <TrashIcon size={22} /> : <ClockIcon size={22} />}
            </div>
            <h1 className="h2">{deleted ? 'Deleted on request' : 'This transfer has expired'}</h1>
            <p className="lede" style={{ fontSize: '0.98rem' }}>
              {deleted
                ? 'The sender removed this transfer. Every stored segment was deleted and the space was released.'
                : `BlazeZoneX keeps originals for ${RETENTION_HOURS} hours, or until the recipient confirms the download. The files are gone — there is no hidden copy.`}
            </p>
          </div>

          <div className="stack" style={{ gap: 10 }}>
            <div className="kv">
              <span>Retention window</span>
              <strong>{RETENTION_HOURS} hours</strong>
            </div>
            <div className="kv">
              <span>Live storage ceiling</span>
              <strong>{formatBytes(MAX_TOTAL_BYTES)}</strong>
            </div>
            <div className="kv">
              <span>Compression applied</span>
              <strong>None, ever</strong>
            </div>
          </div>

          <div className="note">
            <ShieldIcon size={16} />
            <span>Storage has to be recycled at this size to keep BlazeZoneX free — no paid tier exists behind it.</span>
          </div>

          <Link href="/upload" className="btn btn-block btn-lg">
            <UploadIcon size={17} /> Start a new transfer
          </Link>
          <Link href="/" className="btn btn-quiet btn-block btn-sm">
            Back to home <ArrowRightIcon size={14} />
          </Link>
        </div>
      </div>
    </div>
  );
}
