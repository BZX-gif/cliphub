import { errorResponse, json } from '@/lib/http';
import { MAX_TOTAL_BYTES, RETENTION_HOURS } from '@/lib/config';
import { getCapacity } from '@/lib/transfers';
import { serverEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Public read-only status: capacity ledger + whether the app is wired up.
 *  No secrets, no transfer data. */
export async function GET() {
  try {
    if (!serverEnv.isConfigured) {
      return json({
        configured: false,
        maxTotalBytes: MAX_TOTAL_BYTES,
        retentionHours: RETENTION_HOURS,
        capacity: null,
        uploadsEnabled: false,
        message: 'Storage is not connected yet. Uploads are disabled.',
      });
    }
    const capacity = await getCapacity();
    return json({
      configured: true,
      maxTotalBytes: capacity.maxBytes,
      retentionHours: RETENTION_HOURS,
      capacity,
      uploadsEnabled: capacity.availableBytes > 0,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
