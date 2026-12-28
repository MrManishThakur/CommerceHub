import { model, Schema } from 'mongoose';

/** At most one per user, so requesting a new link cancels the previous one. */
const passwordResetSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export const PasswordResetModel = model('PasswordReset', passwordResetSchema);
