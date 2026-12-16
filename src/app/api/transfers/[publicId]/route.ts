import { errorResponse, json } from '@/lib/http';
import { ownerDelete, ownerSummary } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function bearer(request: Request): string {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.headers.get('x-clipbridge-upload-token') ?? '';
}

/** Owner-only summary (requires the upload token issued at creation). */
export async function GET(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    return json(await ownerSummary(publicId, bearer(request)));
  } catch (error) {
    return errorResponse(error);
  }
}

/** Owner-only manual deletion. Deletes the objects, then releases capacity. */
export async function DELETE(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const outcome = await ownerDelete(publicId, bearer(request));
    return json({ deleted: outcome.ok, outcome });
  } catch (error) {
    return errorResponse(error);
  }
}
