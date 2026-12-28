import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { AppError } from '../utils/app-error';

// Counters live in this process's memory: they reset on restart and are not shared
// between servers. Phase 9 moves them to Redis.
const shared = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: () => {
    throw new AppError(429, 'Too many attempts. Please try again later.');
  },
} as const;

/** Limits all sensitive auth requests from one IP address. */
export function createAuthLimiter() {
  return rateLimit({ ...shared, limit: 50 });
}

/** Limits failed logins for one account from one IP address. */
export function createLoginLimiter() {
  return rateLimit({
    ...shared,
    limit: 5,
    skipSuccessfulRequests: true,
    keyGenerator: (req: Request) => {
      const email = String(req.body?.email).trim().toLowerCase();
      return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
    },
  });
}
