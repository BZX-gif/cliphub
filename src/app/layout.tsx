import type { Metadata, Viewport } from 'next';
import './globals.css';
import { UploadSessionProvider } from '@/components/upload-session';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.CLIPBRIDGE_APP_URL || 'https://blazezonex.app'),
  title: {
    default: 'BlazeZoneX — Your clips. Full quality. No compromise.',
    template: password_title_template(),
  },
  description:
    'Send original iPhone videos and photos to Android (or anywhere) byte-for-byte: no compression, no conversion, no quality loss. Password-protected links that self-destruct after 12 hours.',
  applicationName: 'BlazeZoneX',
  keywords: ['video transfer', 'photo transfer', 'original quality', 'iPhone to Android', 'MOV', 'HEVC', 'HDR', 'HEIC', 'no compression'],
  openGraph: {
    title: 'BlazeZoneX',
    description: 'Original-quality, password-protected video and photo transfer. up to 900 MB of live storage. Everything self-destructs after 12 hours.',
    type: 'website',
    siteName: 'BlazeZoneX',
    images: [
      {
        url: '/og.png',
        width: 1200,
        height: 630,
        alt: 'BlazeZoneX — your clips, full quality, no compromise',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'BlazeZoneX',
    description: 'Original-quality, password-protected video and photo transfer. up to 900 MB of live storage. Everything self-destructs after 12 hours.',
    images: ['/og.png'],
  },
  robots: { index: true, follow: true },
};

function password_title_template() {
  return '%s · BlazeZoneX';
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
