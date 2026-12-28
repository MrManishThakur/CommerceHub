import { isDuplicateKeyError } from '../../config/database';
import { AppError } from '../../utils/app-error';
import { hashPassword } from '../../utils/password';
import type { Role, UserDocument } from './user.model';
import * as userRepository from './user.repository';
import type { RegisterInput } from './user.schema';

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

export async function createUser(
  { password, ...profile }: RegisterInput,
  role: Role,
): Promise<PublicUser> {
  const passwordHash = await hashPassword(password);
  try {
    return toPublicUser(await userRepository.insertUser({ ...profile, passwordHash, role }));
  } catch (err) {
    // The unique index decides. Checking first would let two simultaneous requests both pass.
    if (isDuplicateKeyError(err)) throw new AppError(409, 'Email is already registered');
    throw err;
  }
}

/** Safe to run repeatedly: does nothing once any admin exists. */
export async function seedAdmin(input: RegisterInput): Promise<'created' | 'exists'> {
  if (await userRepository.adminExists()) return 'exists';
  await createUser(input, 'admin');
  return 'created';
}
