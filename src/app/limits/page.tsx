import type { Metadata } from 'next';
import Link from 'next/link';
import { CHUNK_SIZE, MAX_TOTAL_BYTES, RETENTION_HOURS, UPLOAD_WINDOW_MINUTES, formatBytes } from '@/lib/config';
import { ArrowRightIcon, GaugeIcon } from '@/components/icons';

export const metadata: Metadata = {
  title: 'Limits & free tier',
  description: 'Exactly which free tiers ClipBridge runs on, what they allow, and how the 400 MB ceiling is enforced.',
};

const rows: Array<[string, string, string]> = [
  ['Application storage ceiling', `${formatBytes(MAX_TOTAL_BYTES)} (400 MB)`, 'Enforced in Postgres with row-locked reservations'],
  ['Retention', `${RETENTION_HOURS} hours`, 'Then objects + metadata are deleted by a scheduled sweep'],
  ['Upload completion window', `${UPLOAD_WINDOW_MINUTES} minutes`, 'Unfinished uploads release their reservation automatically'],
  ['Stored object size', `${formatBytes(CHUNK_SIZE)} per segment`, 'Free-tier object cap is 50 MB, so files are segmented'],
  ['Files per transfer', '10', 'Validated server-side'],
  ['Password length', '6–128 characters', 'scrypt (N=16384, r=8, p=1) with per-transfer salt'],
  ['Signed object URL lifetime', '≤ 60 minutes', 'Minted per segment, per request'],
  ['Download grant lifetime', '45 minutes', 'HMAC-SHA256, transfer-scoped, no password inside'],
];

export default function LimitsPage() {
  return (
    <div className="shell" style={{ paddingTop: 'clamp(30px, 6vw, 60px)' }}>
      <div className="stack" style={{ gap: 26, maxWidth: 860 }}>
        <header className="stack" style={{ gap: 12 }}>
          <span className="eyebrow">
            <GaugeIcon size={12} /> Transparency
          </span>
          <h1 className="h2" style={{ fontSize: 'clamp(1.9rem, 4.6vw, 2.7rem)' }}>
            Limits and the free tier behind them
          </h1>
          <p className="lede" style={{ fontSize: '1rem' }}>
            ClipBridge runs entirely on free plans. No card is charged, no upgrade is offered, and every limit below is
            enforced by the server, not the browser.
          </p>
        </header>

        <div className="card">
          <table className="table">
            <thead>
              <tr>
                <th>Rule</th>
                <th>Value</th>
                <th>How it is enforced</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([rule, value, note]) => (
                <tr key={rule}>
                  <td style={{ color: 'var(--text)', fontWeight: 500 }}>{rule}</td>
                  <td className="mono">{value}</td>
                  <td className="small">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card stack" style={{ gap: 12 }}>
          <span className="eyebrow">Provider allowances (free tiers)</span>
          <table className="table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Free allowance</th>
                <th>Card required?</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Vercel Hobby (hosting)</td>
                <td className="small">Static + serverless hosting, 100 GB bandwidth/month, personal use</td>
                <td className="small">No</td>
              </tr>
              <tr>
                <td>Supabase Free (Postgres)</td>
                <td className="small">500 MB database, 5 GB egress, pauses after 7 days of inactivity</td>
                <td className="small">No</td>
              </tr>
              <tr>
                <td>Supabase Free (Storage)</td>
                <td className="small">1 GB storage, 50 MB max per object, 5 GB + 5 GB cached egress</td>
                <td className="small">No</td>
              </tr>
              <tr>
                <td>Cloudflare R2</td>
                <td className="small">10 GB storage, zero egress — but requires a payment method on file</td>
                <td className="small" style={{ color: 'var(--warn)' }}>
                  Yes — therefore not used
                </td>
              </tr>
            </tbody>
          </table>
          <p className="small" style={{ margin: 0 }}>
            The app-level ceiling ({formatBytes(MAX_TOTAL_BYTES)}) is deliberately far below the provider allowance (1 GB)
            so that orphaned objects during a failed sweep can never push the account into a paid state.
          </p>
        </div>

        <Link href="/upload" className="btn" style={{ alignSelf: 'flex-start' }}>
          Start a transfer <ArrowRightIcon size={16} />
        </Link>
      </div>
    </div>
  );
}
