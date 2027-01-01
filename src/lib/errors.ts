/** Domain error with a stable machine code and an HTTP status. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const Errors = {
  badRequest: (message: string, details?: Record<string, unknown>) => new AppError('bad_request', message, 400, details),
  unauthorized: (message = 'Not authorised for this transfer.') => new AppError('unauthorized', message, 401),
  forbidden: (message = 'Forbidden.') => new AppError('forbidden', message, 403),
  notFound: (message = 'Transfer not found.') => new AppError('not_found', message, 404),
  gone: (message = 'This transfer has expired.', code = 'expired') => new AppError(code, message, 410),
  conflict: (message: string, details?: Record<string, unknown>) => new AppError('conflict', message, 409, details),
  tooMany: (message = 'Too many attempts. Please wait and try again.', details?: Record<string, unknown>) =>
    new AppError('rate_limited', message, 429, details),
  capacity: (message: string, details?: Record<string, unknown>) => new AppError('capacity_exceeded', message, 507, details),
  /** The request is too big for one upload, but it is not a storage shortage:
   *  sending less (or splitting it) works immediately. */
  tooLarge: (message: string, details?: Record<string, unknown>) => new AppError('upload_too_large', message, 413, details),
  storage: (message = 'Object storage is temporarily unavailable.') => new AppError('storage_unavailable', message, 503),
  server: (message = 'Something went wrong on our side.') => new AppError('server_error', message, 500),
  notConfigured: () =>
    new AppError(
      'not_configured',
      'BlazeZoneX is not connected to its storage/database yet (missing environment variables).',
      503,
    ),
};
