import Link from 'next/link';
import { ArrowRightIcon, ClockIcon } from '@/components/icons';

export default function NotFound() {
  return (
    <div className="shell">
      <div className="center-page">
        <div className="center-card card card-lg">
          <div className="center-head">
            <div className="hero-mark" aria-hidden>
              <ClockIcon size={22} />
            </div>
            <h1 className="h2">Nothing here</h1>
            <p className="lede" style={{ fontSize: '0.98rem' }}>
              This page does not exist — or the transfer it pointed at was deleted after its 12-hour window.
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
