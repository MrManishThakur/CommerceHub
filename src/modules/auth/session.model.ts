import { model, Schema } from 'mongoose';

/** One document per login. Deleting it revokes that login. */
const sessionSchema = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    /** Hash of the only refresh token that is currently valid. */
    tokenHash: { type: String, required: true },
    // MongoDB deletes expired documents itself, but up to a minute or more late.
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

export const SessionModel = model('Session', sessionSchema);
