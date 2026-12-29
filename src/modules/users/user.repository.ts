import type { ClientSession, QueryFilter } from 'mongoose';
import { escapeRegExp } from '../../utils/validation';
import { UserModel, type Role, type UserDocument } from './user.model';

export interface NewUser {
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  phone?: string;
}

export interface UserSearch {
  role?: Role;
  isActive?: boolean;
  q?: string;
  page: number;
  limit: number;
}

export async function insertUser(user: NewUser, session: ClientSession): Promise<UserDocument> {
  const [created] = await UserModel.create([user], { session });
  return created!;
}

/** Matches the start of an email or phone number, or the start of any word in a name. */
function matchText(q: string): QueryFilter<UserDocument> {
  const text = escapeRegExp(q); // the user's text must never act as a pattern
  return {
    $or: [
      { email: new RegExp(`^${escapeRegExp(q.toLowerCase())}`) },
      { phone: new RegExp(`^\\+?${text}`) }, // "+" arrives as a space in unencoded URLs
      { name: new RegExp(`(^|\\s)${text}`, 'i') },
    ],
  };
}

export async function findUsers({
  role,
  isActive,
  q,
  page,
  limit,
}: UserSearch): Promise<{ users: UserDocument[]; total: number }> {
  const filter: QueryFilter<UserDocument> = {
    ...(role && { role }),
    ...(isActive !== undefined && { isActive }),
    ...(q !== undefined && matchText(q)),
  };
  const [users, total] = await Promise.all([
    UserModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    UserModel.countDocuments(filter),
  ]);
  return { users, total };
}

export async function findUserById(
  id: string,
  session: ClientSession | null = null,
): Promise<UserDocument | null> {
  return UserModel.findById(id).session(session);
}

export async function findActiveEmailsByRole(roles: Role[]): Promise<string[]> {
  const users = await UserModel.find({ role: { $in: roles }, isActive: true }).select('email').lean();
  return users.map(({ email }) => email);
}

export async function findCustomerUser(
  id: string,
  session: ClientSession | null = null,
): Promise<UserDocument | null> {
  return UserModel.findOne({ _id: id, role: 'customer' }).session(session);
}

/**
 * Confirms in the database that this user is still an active admin, and writes to them so
 * that a transaction disabling or demoting them at the same moment conflicts with this one.
 */
export async function lockActiveAdmin(id: string, session: ClientSession): Promise<boolean> {
  const result = await UserModel.updateOne(
    { _id: id, role: 'admin', isActive: true },
    { $inc: { lockVersion: 1 } },
    { session, timestamps: false },
  );
  return result.matchedCount === 1;
}

export async function updateUser(
  id: string,
  changes: { role?: Role; isActive?: boolean },
  session: ClientSession,
): Promise<UserDocument | null> {
  return UserModel.findOneAndUpdate({ _id: id }, changes, { session, returnDocument: 'after' });
}

export async function updateCustomerUser(
  id: string,
  changes: { name?: string; phone?: string | null },
  session: ClientSession,
): Promise<UserDocument | null> {
  return UserModel.findOneAndUpdate({ _id: id, role: 'customer' }, changes, {
    session,
    returnDocument: 'after',
  });
}

export async function deleteCustomerUser(id: string, session: ClientSession): Promise<boolean> {
  const result = await UserModel.deleteOne({ _id: id, role: 'customer' }, { session });
  return result.deletedCount === 1;
}

export async function findUserByEmail(email: string): Promise<UserDocument | null> {
  return UserModel.findOne({ email });
}

export async function findUserWithPassword(email: string): Promise<UserDocument | null> {
  return UserModel.findOne({ email }).select('+passwordHash');
}

export async function adminExists(): Promise<boolean> {
  return (await UserModel.exists({ role: 'admin' })) !== null;
}

export async function updatePasswordHash(
  id: string,
  passwordHash: string,
  session: ClientSession,
): Promise<void> {
  await UserModel.updateOne({ _id: id }, { passwordHash }, { session });
}
