import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { logger } from '../config/logger';
import { sendError } from '../utils/api-response';
import { AppError } from '../utils/app-error';

/** Errors from Express itself, such as malformed JSON (400) or a body that is too large (413). */
function isClientHttpError(err: unknown): err is Error & { status: number } {
  return (
    err instanceof Error &&
    'status' in err &&
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500
  );
}

// Express recognizes error handlers by their four parameters, so keep all of them.
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.message, err.errors);
    return;
  }
  if (err instanceof ZodError) {
    const errors = err.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
    sendError(res, 400, 'Validation failed', errors);
    return;
  }
  if (isClientHttpError(err)) {
    const malformedJson = 'type' in err && err.type === 'entity.parse.failed';
    sendError(res, err.status, malformedJson ? 'Malformed JSON body' : err.message);
    return;
  }
  // Unexpected: keep the details in our logs and tell the client nothing.
  (req.log ?? logger).error({ err }, 'Unhandled error');
  sendError(res, 500, 'Internal server error');
};
