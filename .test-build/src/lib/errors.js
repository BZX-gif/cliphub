"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Errors = exports.AppError = void 0;
/** Domain error with a stable machine code and an HTTP status. */
class AppError extends Error {
    status;
    code;
    details;
    constructor(code, message, status = 400, details) {
        super(message);
        this.name = 'AppError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}
exports.AppError = AppError;
exports.Errors = {
    badRequest: (message, details) => new AppError('bad_request', message, 400, details),
    unauthorized: (message = 'Not authorised for this transfer.') => new AppError('unauthorized', message, 401),
    forbidden: (message = 'Forbidden.') => new AppError('forbidden', message, 403),
    notFound: (message = 'Transfer not found.') => new AppError('not_found', message, 404),
    gone: (message = 'This transfer has expired.', code = 'expired') => new AppError(code, message, 410),
    conflict: (message, details) => new AppError('conflict', message, 409, details),
    tooMany: (message = 'Too many attempts. Please wait and try again.', details) => new AppError('rate_limited', message, 429, details),
    capacity: (message, details) => new AppError('capacity_exceeded', message, 507, details),
    storage: (message = 'Object storage is temporarily unavailable.') => new AppError('storage_unavailable', message, 503),
    server: (message = 'Something went wrong on our side.') => new AppError('server_error', message, 500),
    notConfigured: () => new AppError('not_configured', 'ClipBridge is not connected to its storage/database yet (missing environment variables).', 503),
};
