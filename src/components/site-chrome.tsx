import Link from 'next/link';
import { BridgeMark } from './icons';

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="shell">
        <Link href="/" className="brand" aria-label="ClipBridge home">
          <BridgeMark size={24} />
          <span>ClipBridge</span>
        </Link>
        <nav className="nav-links" aria-label="Primary">
          <Link href="/#how" className="nav-link hide-sm">
            How it works
          </Link>
          <Link href="/#limits" className="nav-link hide-sm">
            Limits
          </Link>
          <Link href="/upload" className="btn btn-ghost btn-sm">
            Upload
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
          <BridgeMark size={16} />
          <span>ClipBridge · Your clips. Full quality. No compromise.</span>
        </div>
        <div className="footer-note">
          <span>No paid storage. 400 MB live · 12 h retention · SHA-256 verified.</span>
        </div>
      </div>
    </footer>
  );
}
