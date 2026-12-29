import { randomUUID } from 'node:crypto';
import { afterCommit, withTransaction } from '../../config/database';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { sendEmail } from '../../config/mailer';
import { enqueue } from '../../queues/queue';
import { disconnectUser } from '../../sockets/realtime';
import { AppError } from '../../utils/app-error';
import { hashPassword, verifyPassword } from '../../utils/password';
import { createRandomToken, hashToken, signAccessToken } from '../../utils/tokens';
import { recordActivity, tryRecordActivity } from '../activity-logs/activity.service';
import * as userRepository from '../users/user.repository';
import type { RegisterInput } from '../users/user.schema';
import { createUser, toPublicUser, type PublicUser } from '../users/user.service';
import * as authRepository from './auth.repository';
import type { LoginInput, ResetPasswordInput } from './auth.schema';

const DAY_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MINUTES = 30;

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** A refresh token is "<session id>.<secret>". Only a hash of the secret is stored. */
function parseRefreshToken(token: string | undefined): { sessionId: string; secret: string } | null {
  const [sessionId, secret, ...rest] = token?.split('.') ?? [];
  return sessionId && secret && rest.length === 0 ? { sessionId, secret } : null;
}

async function startSession(user: PublicUser): Promise<AuthResult> {
  const sessionId = randomUUID();
  const secret = createRandomToken();
  const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS);
  await authRepository.insertSession({
    id: sessionId,
    userId: user.id,
    tokenHash: hashToken(secret),
    expiresAt: refreshExpiresAt,
  });
  return {
    user,
    accessToken: signAccessToken(user),
    refreshToken: `${sessionId}.${secret}`,
    refreshExpiresAt,
  };
}

export async function register(input: RegisterInput): Promise<AuthResult> {
  return startSession(await createUser(input, 'customer'));
}

let dummyHash: Promise<string> | undefined;

export async function login({ email, password }: LoginInput, ip?: string): Promise<AuthResult> {
  const user = await userRepository.findUserWithPassword(email);
  // Do the same slow work for unknown emails, so response time does not reveal who has an account.
  const hash = user?.passwordHash ?? (await (dummyHash ??= hashPassword(createRandomToken())));
  const passwordMatches = await verifyPassword(password, hash);
  if (!user?.isActive || !passwordMatches) {
    // Also for unknown emails, so both take equally long. The typed email is not saved.
    await tryRecordActivity({
      action: 'user.login_failed',
      actorId: null,
      targetId: user?.id ?? null,
      ip,
    });
    // Said only after the right password, so it does not reveal accounts to strangers.
    if (user && passwordMatches) throw new AppError(403, 'This account is disabled');
    throw new AppError(401, 'Invalid email or password');
  }
  const result = await startSession(toPublicUser(user));
  await tryRecordActivity({ action: 'user.login', actorId: user.id, targetId: user.id, ip });
  return result;
}

export async function refresh(token: string | undefined, ip?: string): Promise<AuthResult> {
  const invalid = new AppError(401, 'Invalid or expired refresh token');
  const parsed = parseRefreshToken(token);
  if (!parsed) throw invalid;

  const { sessionId, secret } = parsed;
  const nextSecret = createRandomToken();
  const session = await authRepository.rotateSession(
    sessionId,
    hashToken(secret),
    hashToken(nextSecret),
  );
  if (!session) {
    // The session exists but this token is not current: it was already used, so someone has
    // a copy. We cannot tell who is the thief, so end the session for both.
    const userId = await authRepository.deleteSession(sessionId);
    if (userId) {
      logger.warn({ userId }, 'Old or expired refresh token used, session revoked');
      await tryRecordActivity({ action: 'user.token_reused', actorId: null, targetId: userId, ip });
    }
    throw invalid;
  }

  const user = await userRepository.findUserById(session.userId);
  if (!user?.isActive) {
    await authRepository.deleteSession(sessionId);
    throw invalid;
  }
  const publicUser = toPublicUser(user);
  return {
    user: publicUser,
    accessToken: signAccessToken(publicUser), // uses the current role from the database
    refreshToken: `${sessionId}.${nextSecret}`,
    refreshExpiresAt: session.expiresAt, // not extended, so every login ends eventually
  };
}

export async function logout(token: string | undefined): Promise<void> {
  const parsed = parseRefreshToken(token);
  if (parsed) await authRepository.deleteSession(parsed.sessionId);
}

export async function getCurrentUser(id: string): Promise<PublicUser> {
  const user = await userRepository.findUserById(id);
  if (!user?.isActive) throw new AppError(401, 'Account is no longer available');
  return toPublicUser(user);
}

/** Queues the email, or sends it directly when there is no queue. */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await userRepository.findUserByEmail(email);
  if (!user?.isActive) return;
  if (await enqueue('send-password-reset', { userId: user.id })) return;
  await sendPasswordReset(user.id);
}

/**
 * Creates the token here, at the last moment, so that only its hash is ever stored. A
 * retry creates a new token, and the link in an earlier email stops working.
 */
export async function sendPasswordReset(userId: string): Promise<void> {
  const user = await userRepository.findUserById(userId);
  if (!user?.isActive) return;

  const token = createRandomToken();
  const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000);
  await authRepository.savePasswordReset(user.id, hashToken(token), expiresAt);

  const link = new URL('/reset-password', env.APP_URL);
  link.searchParams.set('token', token);
  await sendEmail({
    to: user.email,
    subject: 'Reset your CommerceHub password',
    text: `Use this link within ${RESET_TTL_MINUTES} minutes to choose a new password:\n\n${link}\n\nIf you did not ask for this, ignore this email.`,
  });
}

export async function resetPassword(
  { token, password }: ResetPasswordInput,
  ip?: string,
): Promise<void> {
  // Hash first: slow work inside a transaction would hold it open for longer.
  const passwordHash = await hashPassword(password);
  await withTransaction(async (session) => {
    const userId = await authRepository.consumePasswordReset(hashToken(token), session);
    if (!userId) throw new AppError(400, 'Invalid or expired reset token');
    await userRepository.updatePasswordHash(userId, passwordHash, session);
    // Whoever knew the old password must not stay logged in.
    await authRepository.deleteUserSessions(userId, session);
    await recordActivity(
      { action: 'user.password_reset', actorId: userId, targetId: userId, ip },
      session,
    );
    afterCommit(session, () => disconnectUser(userId));
  });
}
