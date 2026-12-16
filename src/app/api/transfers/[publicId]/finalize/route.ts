import { errorResponse, json, readJson } from '@/lib/http';
import { finalizeUpload } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function bearer(request: Request): string {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.headers.get('x-clipbridge-upload-token') ?? '';
}

export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const token = bearer(request);
    const body = await readJson<{ files?: unknown[] }>(request);
    const result = await finalizeUpload(
      publicId,
      token,
      (body.files ?? []) as Parameters<typeof finalizeUpload>[2],
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
