import type { Metadata } from 'next';
import { TransferView } from '@/components/transfer-view';

export const metadata: Metadata = {
  title: 'A private transfer',
  robots: { index: false, follow: false, nocache: true },
  referrer: 'no-referrer',
};

export default async function TransferPage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  return <TransferView publicId={publicId} />;
}
