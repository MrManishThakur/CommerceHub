import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const PAYMENT_STATUSES = [
  'created', // waiting for the customer to pay
  'paid',
  'refund_pending', // we owe the customer a refund
  'refunded',
  'refund_failed', // needs a manager to retry
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** One per order. Holds Razorpay's IDs and the result, never card or bank details. */
const paymentSchema = new Schema(
  {
    /** Same as the order's ID. */
    _id: { type: Schema.Types.ObjectId, required: true },
    amountPaise: { type: Number, required: true },
    currency: { type: String, required: true },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: 'created' },
    razorpayOrderId: { type: String, required: true, unique: true },
    razorpayPaymentId: { type: String, default: null, index: true },
    razorpayRefundId: { type: String, default: null },
    /** When Razorpay confirmed that the money went back. */
    refundedAt: { type: Date },
    /** Part of the refund's idempotency key. Goes up only when a refund has really failed. */
    refundAttempt: { type: Number, default: 1 },
    /** Why the latest payment attempt failed. The customer may still try again. */
    lastFailure: { type: String, default: null },
  },
  { timestamps: true },
);

paymentSchema.index({ updatedAt: 1 }, { partialFilterExpression: { status: 'refund_pending' } });

paymentSchema.index({ refundedAt: 1 }, { sparse: true });

/** Webhooks already handled. Razorpay retries for 24 hours, so 30 days is more than enough. */
const webhookEventSchema = new Schema({
  _id: { type: String, required: true },
  type: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, expires: 30 * 24 * 60 * 60 },
});

export type PaymentDocument = HydratedDocument<InferSchemaType<typeof paymentSchema>>;
export const PaymentModel = model('Payment', paymentSchema);
export const WebhookEventModel = model('WebhookEvent', webhookEventSchema);
