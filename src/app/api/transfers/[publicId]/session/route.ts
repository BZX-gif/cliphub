import { errorResponse, json } from '@/lib/http';
import { getSession } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Restores a recipient view from a still-valid (≤45 min) download grant. */
export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const grant = request.headers.get('x-clipbridge-grant') ?? '';
    return json(await getSession(publicId, grant));
  } catch (error) {
    return errorResponse(error);
  }
}
