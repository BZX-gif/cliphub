import Link from 'next/link';
import { FlowerMark } from './icons';

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="shell">
        <Link href="/" className="brand" aria-label="BlazeZoneX home">
          <FlowerMark size={24} />
          <span>BlazeZoneX</span>
        </Link>
        <nav className="nav-links" aria-label="Primary">
          <Link href="/upload" className="btn btn-ghost btn-sm">
            Send clips & photos
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="shell">
        <div className="footer-note">
          <FlowerMark size={16} />
          <span>BlazeZoneX</span>
        </div>
        <div className="footer-note">
          <span>900 MB live · unlimited reuse · 12 h retention · SHA-256 verified</span>
        </div>
      </div>
    </footer>
  );
}
