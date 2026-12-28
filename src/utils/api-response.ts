import type { Response } from 'express';
import type { ErrorDetail } from './app-error';

interface SuccessOptions {
  statusCode?: number;
  message?: string;
  meta?: Record<string, unknown>;
}

export function sendSuccess(
  res: Response,
  data: unknown,
  { statusCode = 200, message = 'OK', meta = {} }: SuccessOptions = {},
): void {
  res.status(statusCode).json({ success: true, message, data, meta });
}

export function sendError(
  res: Response,
  statusCode: number,
  message: string,
  errors: ErrorDetail[] = [],
): void {
  res.status(statusCode).json({ success: false, message, errors });
}
