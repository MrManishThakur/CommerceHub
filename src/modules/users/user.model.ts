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
    phone: { type: String, default: null },
    /** A disabled user cannot log in or refresh tokens. */
    isActive: { type: Boolean, default: true },
    /** Changed only to make conflicting transactions collide. See lockActiveAdmin. */
    lockVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true },
);

userSchema.index({ createdAt: -1, _id: -1 });
userSchema.index({ role: 1, createdAt: -1, _id: -1 });

export type UserDocument = HydratedDocument<InferSchemaType<typeof userSchema>>;
export const UserModel = model('User', userSchema);
