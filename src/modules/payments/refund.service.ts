import { logger } from '../../config/logger';
import { AppError } from '../../utils/app-error';
import * as paymentRepository from './payment.repository';
import { createRazorpayRefund } from './razorpay.client';

/**
 * Sends a refund that is already saved as "refund_pending". If this fails, nothing is lost:
 * it stays pending, and trying again is safe because the idempotency key stays the same.
 */
async function sendRefund(orderId: string): Promise<void> {
  const payment = await paymentRepository.findPayment(orderId);
  if (payment?.status !== 'refund_pending' || payment.razorpayRefundId) return;
  if (!payment.razorpayPaymentId) return;

  const refund = await createRazorpayRefund(
    payment.razorpayPaymentId,
    payment.amountPaise,
    `refund-${orderId}-${payment.refundAttempt}`,
  );
  await paymentRepository.recordRefund(orderId, refund.id, refund.status);
}

/**
 * Not awaited by callers, because a slow provider must not delay them.
 * Phase 10 moves this to a queue that retries by itself.
 */
export function startRefund(orderId: string): void {
  sendRefund(orderId).catch((err: unknown) => {
    logger.error({ err, orderId }, 'Refund not sent, it stays pending');
  });
}

/** For managers, when a refund failed or could not be sent. */
export async function retryRefund(orderId: string): Promise<void> {
  const payment = await paymentRepository.findPayment(orderId);
  if (!payment) throw new AppError(404, 'Payment not found');
  if (payment.status !== 'refund_pending' && payment.status !== 'refund_failed') {
    throw new AppError(409, 'This payment has no refund to retry');
  }
  await paymentRepository.reopenFailedRefund(orderId);
  await sendRefund(orderId);
}
