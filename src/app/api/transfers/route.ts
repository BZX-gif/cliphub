import { clientIp, errorResponse, json, readJson } from '@/lib/http';
import { createTransfer, type CreateTransferInput } from '@/lib/transfers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

interface Body {
  files?: Array<{ name?: string; size?: number; type?: string }>;
  password?: string;
}

export async function POST(request: Request) {
  try {
    const body = await readJson<Body>(request);
    const files = (body.files ?? []).map((file) => ({
      name: String(file?.name ?? ''),
      size: Number(file?.size ?? 0),
      type: file?.type ? String(file.type) : undefined,
    }));

    const input: CreateTransferInput = {
      files,
      password: String(body.password ?? ''),
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent') ?? undefined,
    };

    const result = await createTransfer(input);
    return json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
