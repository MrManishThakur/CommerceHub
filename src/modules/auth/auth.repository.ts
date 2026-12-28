import type { ClientSession } from 'mongoose';
import { PasswordResetModel } from './password-reset.model';
import { SessionModel } from './session.model';

interface NewSession {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export async function insertSession({ id, ...session }: NewSession): Promise<void> {
  await SessionModel.create({ _id: id, ...session });
}

/**
 * Swaps the token hash only if the old one is still current. MongoDB does this as one
 * step, so of two simultaneous requests with the same token only one can succeed.
 */
export async function rotateSession(
  id: string,
  currentHash: string,
  nextHash: string,
): Promise<{ userId: string; expiresAt: Date } | null> {
  const session = await SessionModel.findOneAndUpdate(
    { _id: id, tokenHash: currentHash, expiresAt: { $gt: new Date() } },
    { tokenHash: nextHash },
  );
  return session && { userId: session.userId.toString(), expiresAt: session.expiresAt };
}

/** Returns the owner's ID when a session was deleted. */
export async function deleteSession(id: string): Promise<string | null> {
  const session = await SessionModel.findOneAndDelete({ _id: id });
  return session && session.userId.toString();
}

export async function deleteUserSessions(userId: string, session: ClientSession): Promise<void> {
  await SessionModel.deleteMany({ userId }, { session });
}

export async function savePasswordReset(
  userId: string,
  tokenHash: string,
  expiresAt: Date,
): Promise<void> {
  await PasswordResetModel.updateOne({ userId }, { tokenHash, expiresAt }, { upsert: true });
}

export async function deletePasswordReset(userId: string, session: ClientSession): Promise<void> {
  await PasswordResetModel.deleteOne({ userId }, { session });
}

/** Finds and deletes in one step, so a reset token works only once. */
export async function consumePasswordReset(
  tokenHash: string,
  session: ClientSession,
): Promise<string | null> {
  const reset = await PasswordResetModel.findOneAndDelete(
    { tokenHash, expiresAt: { $gt: new Date() } },
    { session },
  );
  return reset && reset.userId.toString();
}
