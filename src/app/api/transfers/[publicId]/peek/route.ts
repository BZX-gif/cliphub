import { clientIp, errorResponse, json } from '@/lib/http';
import { lazyExpire, peekTransfer, rateLimit } from '@/lib/transfers';
import { Errors } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Shows how big a transfer is and when it expires — never file names or
 *  checksums, which stay behind the password. */
export async function GET(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const allowed = await rateLimit('manifest', `peek:${clientIp(request)}`);
    if (!allowed) throw Errors.tooMany('Too many requests. Please wait a moment.');

    const peek = await peekTransfer(publicId);
    if (peek.status === 'expired' || !peek.ready) {
      void lazyExpire(publicId);
    }
    return json(peek);
  } catch (error) {
    return errorResponse(error);
  }
}
