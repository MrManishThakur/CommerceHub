import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const NOTIFICATION_KINDS = [
  'order-status', // refId: order,    detail: the new status
  'low-stock', //    refId: product
  'cart-reminder', // refId: customer
  'sales-report', // refId: a date, such as 2026-01-31
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const DAY_SECONDS = 24 * 60 * 60;

/**
 * The outbox: emails we have promised to send. Saved in the same transaction as the change
 * they announce. Holds no email text or address: those are looked up when it is sent.
 */
const notificationSchema = new Schema(
  {
    /** Describes the event, so the same event can never create a second email. */
    _id: { type: String, required: true },
    kind: { type: String, enum: NOTIFICATION_KINDS, required: true },
    refId: { type: String, required: true },
    detail: { type: String, default: null },
    status: {
      type: String,
      // skipped: no longer relevant when it was about to be sent
      enum: ['pending', 'sent', 'skipped', 'failed'],
      default: 'pending',
    },
    /** While in the future, one worker is sending this and others must leave it alone. */
    lockedUntil: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, expires: 30 * DAY_SECONDS },
  },
  { versionKey: false },
);

notificationSchema.index({ status: 1, createdAt: 1 });

export type NotificationDocument = HydratedDocument<InferSchemaType<typeof notificationSchema>>;
export const NotificationModel = model('Notification', notificationSchema);
