import { clientIp, errorResponse, json, readJson } from '@/lib/http';
import { getManifest } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

function grant(request: Request): string {
  return request.headers.get('x-clipbridge-grant') ?? '';
}

/** Returns short-lived signed URLs for every stored chunk. The grant proves the
 *  caller entered the password; it is not a password and never contains one. */
export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const body = await readJson<{ fileId?: string }>(request).catch(() => ({}) as { fileId?: string });
    const fileId = typeof body.fileId === 'string' ? body.fileId : undefined;
    const manifest = await getManifest(publicId, grant(request), clientIp(request), fileId);
    return json(manifest);
  } catch (error) {
    return errorResponse(error);
  }
}
