import { errorResponse, json } from '@/lib/http';
import { ownerDelete } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function bearer(request: Request): string {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.headers.get('x-clipbridge-upload-token') ?? '';
}

/** Cancel an in-flight upload: objects are deleted and the reservation is
 *  released immediately, so the shared storage budget is not held hostage. */
export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const outcome = await ownerDelete(publicId, bearer(request));
    return json({ aborted: outcome.ok, outcome });
  } catch (error) {
    return errorResponse(error);
  }
}
