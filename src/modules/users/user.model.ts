import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const ROLES = ['admin', 'manager', 'staff', 'customer'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    // Left out of query results unless asked for, so it cannot leak by accident.
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, required: true },
  },
  { timestamps: true },
);

export type UserDocument = HydratedDocument<InferSchemaType<typeof userSchema>>;
export const UserModel = model('User', userSchema);
