import { errorResponse, json, readJson } from '@/lib/http';
import { issueUploadUrls } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

function bearer(request: Request): string {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.headers.get('x-clipbridge-upload-token') ?? '';
}

export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const token = bearer(request);
    const body = await readJson<{ fileId?: string; fromChunk?: number; toChunk?: number }>(request);
    const result = await issueUploadUrls(publicId, token, {
      fileId: String(body.fileId ?? ''),
      fromChunk: Number(body.fromChunk ?? 0),
      toChunk: Number(body.toChunk ?? 63),
    });
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
