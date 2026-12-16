import { errorResponse, json, readJson } from '@/lib/http';
import { confirmDownload } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

function grant(request: Request): string {
  return request.headers.get('x-clipbridge-grant') ?? '';
}

export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const body = await readJson<{ fileIds?: string[] }>(request);
    const result = await confirmDownload(publicId, grant(request), Array.isArray(body.fileIds) ? body.fileIds : []);
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
