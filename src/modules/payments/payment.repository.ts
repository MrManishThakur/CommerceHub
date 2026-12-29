import type { ClientSession } from 'mongoose';
import {
  PaymentModel,
  WebhookEventModel,
  type PaymentDocument,
  type PaymentStatus,
} from './payment.model';

const after = { returnDocument: 'after' } as const;

export async function insertPayment(payment: {
  orderId: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency: string;
}): Promise<PaymentDocument> {
  const { orderId, ...fields } = payment;
  return PaymentModel.create({ _id: orderId, ...fields });
}

export async function findPayment(orderId: string): Promise<PaymentDocument | null> {
  return PaymentModel.findById(orderId);
}

export async function findPaymentBy(
  key: { razorpayOrderId: string } | { razorpayPaymentId: string },
  session: ClientSession,
): Promise<PaymentDocument | null> {
  return PaymentModel.findOne(key).session(session);
}

/** Records the captured payment once. Returns null when one was already recorded. */
export async function recordCapture(
  orderId: string,
  razorpayPaymentId: string,
  status: 'paid' | 'refund_pending',
  session: ClientSession,
): Promise<PaymentDocument | null> {
  return PaymentModel.findOneAndUpdate(
    { _id: orderId, status: 'created' },
    { status, razorpayPaymentId, lastFailure: null },
    { session, ...after },
  );
}

/**
 * Ignored once the order is paid, because webhooks can arrive in the wrong order. Returns
 * the order ID when it was saved.
 */
export async function recordFailedAttempt(
  razorpayOrderId: string,
  reason: string,
  session: ClientSession,
): Promise<string | null> {
  const payment = await PaymentModel.findOneAndUpdate(
    { razorpayOrderId, status: 'created' },
    { lastFailure: reason },
    { session },
  );
  return payment && payment.id;
}

/** Order IDs of refunds that Razorpay has not accepted yet, oldest first. */
export async function findUnsentRefunds(): Promise<string[]> {
  const payments = await PaymentModel.find({ status: 'refund_pending', razorpayRefundId: null })
    .sort({ updatedAt: 1 })
    .limit(100)
    .select('_id')
    .lean();
  return payments.map(({ _id }) => _id.toString());
}

/** Marks a paid order for refund. Returns false when there is nothing to refund. */
export async function requestRefund(orderId: string, session: ClientSession): Promise<boolean> {
  const result = await PaymentModel.updateOne(
    { _id: orderId, status: 'paid' },
    { status: 'refund_pending' },
    { session },
  );
  return result.matchedCount === 1;
}

const REFUND_STATUS = {
  pending: 'refund_pending',
  processed: 'refunded',
  failed: 'refund_failed',
} as const satisfies Record<string, PaymentStatus>;

/**
 * Saves a refund result. "processed" always wins, because the money has gone back, even if
 * it was refunded by hand in the dashboard. Other results apply only to the current refund.
 * Returns false when there was nothing to change, such as for a repeated webhook.
 */
export async function recordRefund(
  orderId: string,
  razorpayRefundId: string,
  result: keyof typeof REFUND_STATUS,
  session: ClientSession,
): Promise<boolean> {
  const saved = await PaymentModel.updateOne(
    {
      _id: orderId,
      ...(result === 'processed'
        ? { status: { $in: ['paid', 'refund_pending', 'refund_failed'] } }
        : { status: 'refund_pending', razorpayRefundId: { $in: [null, razorpayRefundId] } }),
    },
    {
      $set: {
        status: REFUND_STATUS[result],
        razorpayRefundId,
        ...(result === 'processed' && { refundedAt: new Date() }),
      },
      $inc: { refundAttempt: result === 'failed' ? 1 : 0 },
    },
    { session },
  );
  return saved.matchedCount === 1;
}

export async function reopenFailedRefund(orderId: string, session: ClientSession): Promise<void> {
  await PaymentModel.updateOne(
    { _id: orderId, status: 'refund_failed' },
    { status: 'refund_pending', razorpayRefundId: null },
    { session },
  );
}

/** Throws a duplicate key error when this event was already handled. */
export async function insertWebhookEvent(
  id: string,
  type: string,
  session: ClientSession,
): Promise<void> {
  await WebhookEventModel.create([{ _id: id, type }], { session });
}
