import { clientIp, errorResponse, json, readJson } from '@/lib/http';
import { unlockTransfer } from '@/lib/transfers';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const body = await readJson<{ password?: string }>(request);
    const password = body.password;
    if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
      throw new AppError('bad_request', 'Enter the password for this transfer.', 400);
    }
    const result = await unlockTransfer(publicId, password, clientIp(request));
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
