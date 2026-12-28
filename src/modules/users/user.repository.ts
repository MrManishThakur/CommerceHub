import type { ClientSession } from 'mongoose';
import { UserModel, type Role, type UserDocument } from './user.model';

export interface NewUser {
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
}

export async function insertUser(user: NewUser): Promise<UserDocument> {
  return UserModel.create(user);
}

export async function findUserById(id: string): Promise<UserDocument | null> {
  return UserModel.findById(id);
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
