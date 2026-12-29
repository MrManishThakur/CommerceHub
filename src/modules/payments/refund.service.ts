import type { ClientSession } from 'mongoose';
import { withTransaction } from '../../config/database';
import { logger } from '../../config/logger';
import { enqueue } from '../../queues/queue';
import { AppError } from '../../utils/app-error';
import { recordActivity } from '../activity-logs/activity.service';
import * as paymentRepository from './payment.repository';
import { createRazorpayRefund } from './razorpay.client';

/** Saves what Razorpay told us about a refund, directly or by webhook. */
export async function saveRefundResult(
  orderId: string,
  refund: { id: string; status: 'pending' | 'processed' | 'failed' },
  session: ClientSession,
): Promise<void> {
  const { id, status } = refund;
  const changed = await paymentRepository.recordRefund(orderId, id, status, session);
  if (!changed || status === 'pending') return;
  const action = status === 'processed' ? 'payment.refunded' : 'payment.refund_failed';
  await recordActivity(
    { action, actorId: null, targetId: orderId, details: { razorpayRefundId: id } },
    session,
  );
}

/**
 * Sends a refund that is already saved as "refund_pending". If this fails, nothing is lost:
 * it stays pending, and trying again is safe because the idempotency key stays the same.
 */
export async function sendRefund(orderId: string): Promise<void> {
  const payment = await paymentRepository.findPayment(orderId);
  if (payment?.status !== 'refund_pending' || payment.razorpayRefundId) return;
  if (!payment.razorpayPaymentId) return;

  const refund = await createRazorpayRefund(
    payment.razorpayPaymentId,
    payment.amountPaise,
    `refund-${orderId}-${payment.refundAttempt}`,
  );
  await withTransaction((session) => saveRefundResult(orderId, refund, session));
}

/** Tries for about an hour. While the refund stays pending, each new hour starts again. */
async function queueRefund(orderId: string): Promise<boolean> {
  const hour = new Date().toISOString().slice(0, 13);
  return enqueue('send-refund', { orderId }, { jobId: `refund-${orderId}-${hour}`, attempts: 8 });
}

/** Uses the queue, or sends directly when there is none. Never throws. */
async function queueOrSendRefund(orderId: string): Promise<void> {
  try {
    if (!(await queueRefund(orderId))) await sendRefund(orderId);
  } catch (err) {
    logger.error({ err, orderId }, 'Refund not sent, it stays pending');
  }
}

/** Not awaited by callers, because a slow provider must not delay them. */
export function startRefund(orderId: string): void {
  void queueOrSendRefund(orderId);
}

/** For the scheduler: refunds that were saved but never reached Razorpay. */
export async function startStuckRefunds(): Promise<void> {
  for (const orderId of await paymentRepository.findUnsentRefunds()) {
    await queueOrSendRefund(orderId);
  }
}

/** For managers, when a refund failed or could not be sent. */
export async function retryRefund(orderId: string, actorId: string): Promise<void> {
  const payment = await paymentRepository.findPayment(orderId);
  if (!payment) throw new AppError(404, 'Payment not found');
  if (payment.status !== 'refund_pending' && payment.status !== 'refund_failed') {
    throw new AppError(409, 'This payment has no refund to retry');
  }
  await withTransaction(async (session) => {
    await paymentRepository.reopenFailedRefund(orderId, session);
    await recordActivity(
      { action: 'payment.refund_retried', actorId, targetId: orderId },
      session,
    );
  });
  await sendRefund(orderId);
}
