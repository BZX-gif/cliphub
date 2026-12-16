import type { Metadata, Viewport } from 'next';
import './globals.css';
import { UploadSessionProvider } from '@/components/upload-session';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.CLIPBRIDGE_APP_URL || 'https://clipbridge.app'),
  title: {
    default: 'ClipBridge — Your clips. Full quality. No compromise.',
    template: password_title_template(),
  },
  description:
    'Send original iPhone videos to Android (or anywhere) byte-for-byte: no compression, no conversion, no quality loss. Password-protected links that self-destruct after 12 hours.',
  applicationName: 'ClipBridge',
  keywords: ['video transfer', 'original quality', 'iPhone to Android', 'MOV', 'HEVC', 'HDR', 'no compression'],
  openGraph: {
    title: 'ClipBridge — Your clips. Full quality. No compromise.',
    description: 'Original-quality, password-protected video transfer. 400 MB of live storage. Everything self-destructs after 12 hours.',
    type: 'website',
    siteName: 'ClipBridge',
  },
  robots: { index: true, follow: true },
};

function password_title_template() {
  return '%s · ClipBridge';
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
  themeColor: '#000000',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <UploadSessionProvider>
          <SiteHeader />
          <main>{children}</main>
          <SiteFooter />
        </UploadSessionProvider>
      </body>
    </html>
  );
}
