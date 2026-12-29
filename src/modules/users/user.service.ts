import { afterCommit, isDuplicateKeyError, withTransaction } from '../../config/database';
import { disconnectUser } from '../../sockets/realtime';
import { AppError } from '../../utils/app-error';
import { hashPassword } from '../../utils/password';
import { describeChanges, recordActivity } from '../activity-logs/activity.service';
import * as authRepository from '../auth/auth.repository';
import { insertCustomer } from '../customers/customer.repository';
import type { Role, UserDocument } from './user.model';
import * as userRepository from './user.repository';
import type { ListUsersInput, RegisterInput, UpdateUserInput } from './user.schema';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

/** Lists the allowed fields, so a new private field is hidden by default. */
export function toPublicUser(user: UserDocument): PublicUser {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

/** For staff screens: also shows contact details and account status. */
export function toUserDetails(user: UserDocument) {
  return {
    ...toPublicUser(user),
    phone: user.phone ?? null,
    isActive: user.isActive,
    createdAt: user.createdAt,
  };
}

export type UserDetails = ReturnType<typeof toUserDetails>;

/**
 * A customer always gets a profile too: both are saved, or neither. `actorId` is who created
 * the account: null for the system, and left out when people register themselves.
 */
export async function createUser(
  { password, ...profile }: RegisterInput & { phone?: string },
  role: Role,
  actorId?: string | null,
): Promise<PublicUser> {
  const passwordHash = await hashPassword(password);
  try {
    const user = await withTransaction(async (session) => {
      const created = await userRepository.insertUser({ ...profile, passwordHash, role }, session);
      if (role === 'customer') await insertCustomer(created.id, session);
      await recordActivity(
        {
          action: 'user.created',
          actorId: actorId === undefined ? created.id : actorId,
          targetId: created.id,
          details: { role },
        },
        session,
      );
      return created;
    });
    return toPublicUser(user);
  } catch (err) {
    // The unique index decides. Checking first would let two simultaneous requests both pass.
    if (isDuplicateKeyError(err)) throw new AppError(409, 'Email is already registered');
    throw err;
  }
}

export async function listUsers({
  status,
  ...search
}: ListUsersInput): Promise<{ users: UserDetails[]; total: number }> {
  const { users, total } = await userRepository.findUsers({
    ...search,
    ...(status && { isActive: status === 'active' }),
  });
  return { users: users.map(toUserDetails), total };
}

export async function getUser(id: string): Promise<UserDetails> {
  const user = await userRepository.findUserById(id);
  if (!user) throw new AppError(404, 'User not found');
  return toUserDetails(user);
}

export async function updateUser(
  id: string,
  changes: UpdateUserInput,
  actorId: string,
): Promise<UserDetails> {
  // Together with lockActiveAdmin, this guarantees that one active admin always remains.
  if (id === actorId) throw new AppError(409, 'You cannot change your own role or status');

  return withTransaction(async (session) => {
    if (!(await userRepository.lockActiveAdmin(actorId, session))) {
      throw new AppError(403, 'You do not have permission to do this');
    }
    const user = await userRepository.findUserById(id, session);
    if (!user) throw new AppError(404, 'User not found');
    if (changes.role && user.role === 'customer') {
      throw new AppError(409, 'A customer account cannot become a staff account');
    }
    if (changes.isActive === false) await authRepository.deleteUserSessions(id, session);
    const updated = await userRepository.updateUser(id, changes, session);
    const after = toUserDetails(updated!); // read in the same transaction, so it exists
    const details = describeChanges(toUserDetails(user), after, { show: ['role', 'isActive'] });
    if (details) {
      await recordActivity({ action: 'user.updated', actorId, targetId: id, details }, session);
      afterCommit(session, () => disconnectUser(id)); // an active user reconnects with the new role
    }
    return after;
  });
}

/** Safe to run repeatedly: does nothing once any admin exists. */
export async function seedAdmin(input: RegisterInput): Promise<'created' | 'exists'> {
  if (await userRepository.adminExists()) return 'exists';
  await createUser(input, 'admin', null);
  return 'created';
}
