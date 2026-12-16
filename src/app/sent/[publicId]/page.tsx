import type { Metadata } from 'next';
import { SentView } from '@/components/sent-view';

export const metadata: Metadata = {
  title: 'Transfer created',
  robots: { index: false, follow: false },
};

export default async function SentPage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  return <SentView publicId={publicId} />;
}
