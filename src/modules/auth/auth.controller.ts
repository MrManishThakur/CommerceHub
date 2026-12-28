import type { CookieOptions, RequestHandler, Response } from 'express';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import { registerSchema } from '../users/user.schema';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema } from './auth.schema';
import * as authService from './auth.service';

const REFRESH_COOKIE = 'refreshToken';
const cookieOptions: CookieOptions = {
  httpOnly: true, // page JavaScript cannot read it
  secure: env.NODE_ENV === 'production', // HTTPS only
  sameSite: 'strict', // other sites cannot send it, which blocks CSRF
  path: '/api/v1/auth',
};

function sendAuthResult(
  res: Response,
  { refreshToken, refreshExpiresAt, ...data }: authService.AuthResult,
  statusCode: number,
  message: string,
): void {
  res.cookie(REFRESH_COOKIE, refreshToken, { ...cookieOptions, expires: refreshExpiresAt });
  sendSuccess(res, data, { statusCode, message });
}

function readRefreshCookie(cookies: Record<string, unknown>): string | undefined {
  const value = cookies[REFRESH_COOKIE];
  // cookie-parser turns values starting with "j:" into objects.
  return typeof value === 'string' ? value : undefined;
}

export const register: RequestHandler = async (req, res) => {
  const result = await authService.register(registerSchema.parse(req.body));
  sendAuthResult(res, result, 201, 'Registered');
};

export const login: RequestHandler = async (req, res) => {
  sendAuthResult(res, await authService.login(loginSchema.parse(req.body)), 200, 'Logged in');
};

export const refresh: RequestHandler = async (req, res) => {
  const result = await authService.refresh(readRefreshCookie(req.cookies));
  sendAuthResult(res, result, 200, 'Token refreshed');
};

export const logout: RequestHandler = async (req, res) => {
  await authService.logout(readRefreshCookie(req.cookies));
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  sendSuccess(res, null, { message: 'Logged out' });
};

export const me: RequestHandler = async (req, res) => {
  if (!req.user) throw new AppError(401, 'Authentication required');
  sendSuccess(res, { user: await authService.getCurrentUser(req.user.id) });
};

export const forgotPassword: RequestHandler = (req, res) => {
  const { email } = forgotPasswordSchema.parse(req.body);
  // Not awaited: waiting only when the account exists would reveal it through response time.
  // An email in progress is lost if the process stops. Phase 10 moves this to a queue.
  authService.sendPasswordReset(email).catch((err: unknown) => {
    logger.error({ err }, 'Could not send password reset email');
  });
  sendSuccess(res, null, { message: 'If that email is registered, a reset link has been sent' });
};

export const resetPassword: RequestHandler = async (req, res) => {
  await authService.resetPassword(resetPasswordSchema.parse(req.body));
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  sendSuccess(res, null, { message: 'Password changed. Please log in again.' });
};
