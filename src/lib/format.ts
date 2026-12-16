export { formatBytes } from './config';

/** "11h 42m", "9m 12s", "expired" — tuned for a 12 hour window. */
export function timeLeft(iso: string | number | Date, now = Date.now()): string {
  const target = typeof iso === 'object' ? iso.getTime() : typeof iso === 'number' ? iso : new Date(iso).getTime();
  if (!Number.isFinite(target)) return '—';
  const ms = target - now;
  if (ms <= 0) return 'expired';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

export function shortHash(hash: string | null | undefined, size = 10): string {
  if (!hash) return '—';
  return `${hash.slice(0, size)}…${hash.slice(-4)}`;
}

export function percent(value: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, (value / total) * 100));
}
