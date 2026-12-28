import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';
import { ROLES, type Role } from '../modules/users/user.model';

export interface AuthUser {
  id: string;
  role: Role;
}

export function isStaff(user?: AuthUser): boolean {
  return user !== undefined && user.role !== 'customer';
}

const ISSUER = 'commercehub';
const ALGORITHM = 'HS256';
const claimsSchema = z.object({ sub: z.string(), role: z.enum(ROLES) });

export function signAccessToken({ id, role }: AuthUser): string {
  return jwt.sign({ role }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: id,
    issuer: ISSUER,
    expiresIn: env.ACCESS_TOKEN_TTL_MINUTES * 60,
  });
}

/** Returns null for any token that is expired, altered or not ours. */
export function verifyAccessToken(token: string): AuthUser | null {
  try {
    // Fixing the algorithm stops a token from choosing its own, such as "none".
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: [ALGORITHM], issuer: ISSUER });
    const claims = claimsSchema.safeParse(payload);
    return claims.success ? { id: claims.data.sub, role: claims.data.role } : null;
  } catch (err) {
    if (err instanceof jwt.JsonWebTokenError) return null;
    throw err;
  }
}

export function createRandomToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * A fast hash is safe here because the input is 256 random bits, which cannot be guessed.
 * Passwords can be guessed, so they need the slow hash in password.ts.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
