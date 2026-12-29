import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** The part before the dot says what `targetId` is. For stock it is the product, for payments the order. */
export const ACTIVITY_ACTIONS = [
  'user.login',
  'user.login_failed',
  'user.token_reused', // an old refresh token was used: possible theft
  'user.password_reset',
  'user.created',
  'user.updated',
  'customer.updated',
  'customer.deleted',
  'product.created',
  'product.updated',
  'product.deleted',
  'stock.adjusted',
  'stock.threshold_changed',
  'order.created',
  'order.status_changed',
  'payment.captured',
  'payment.failed',
  'payment.needs_attention', // money arrived that we cannot match: refund it by hand
  'payment.refund_requested',
  'payment.refund_retried',
  'payment.refunded',
  'payment.refund_failed',
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

const RETENTION_SECONDS = 180 * 24 * 60 * 60;

/** Who did what, and when. Records are only ever added, then deleted after 180 days. */
const activitySchema = new Schema({
  action: { type: String, enum: ACTIVITY_ACTIONS, required: true },
  /** null when it was the system, or someone who is not logged in. */
  actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  /** null for a failed login with an unknown email. */
  targetId: { type: Schema.Types.ObjectId, default: null },
  details: { type: Schema.Types.Mixed, default: null },
  /** Only for logins and password resets. */
  ip: { type: String },
  createdAt: { type: Date, default: Date.now, expires: RETENTION_SECONDS },
});

// Newest first is _id order, so these cover each filter and its sorting.
activitySchema.index({ actorId: 1, _id: -1 });
activitySchema.index({ targetId: 1, _id: -1 });
activitySchema.index({ action: 1, _id: -1 });

export type ActivityDocument = HydratedDocument<InferSchemaType<typeof activitySchema>>;
export const ActivityModel = model('Activity', activitySchema);
