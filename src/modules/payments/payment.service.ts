import { randomBytes } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { isDuplicateKeyError, withTransaction } from '../../config/database';
import { logger } from '../../config/logger';
import { AppError } from '../../utils/app-error';
import { hashToken, isStaff, type AuthUser } from '../../utils/tokens';
import { recordActivity } from '../activity-logs/activity.service';
import { findOrder } from '../orders/order.repository';
import { settlePayment } from '../orders/order.service';
import type { PaymentDocument } from './payment.model';
import * as paymentRepository from './payment.repository';
import { webhookPayloads, webhookSchema, type VerifyPaymentInput } from './payment.schema';
import * as razorpay from './razorpay.client';
import { saveRefundResult, startRefund } from './refund.service';

function toPayment(payment: PaymentDocument) {
  return {
    orderId: payment.id as string,
    status: payment.status,
    amountPaise: payment.amountPaise,
    currency: payment.currency,
    razorpayOrderId: payment.razorpayOrderId,
    razorpayPaymentId: payment.razorpayPaymentId ?? null,
    razorpayRefundId: payment.razorpayRefundId ?? null,
    lastFailure: payment.lastFailure ?? null,
  };
}

export type Payment = ReturnType<typeof toPayment>;

async function findVisibleOrder(orderId: string, viewer: AuthUser) {
  const order = await findOrder(orderId, isStaff(viewer) ? undefined : viewer.id);
  if (!order) throw new AppError(404, 'Order not found');
  return order;
}

export async function getPayment(orderId: string, viewer: AuthUser): Promise<Payment> {
  await findVisibleOrder(orderId, viewer);
  const payment = await paymentRepository.findPayment(orderId);
  if (!payment) throw new AppError(404, 'Payment not found');
  return toPayment(payment);
}

/** Prepares a payment. Calling it again returns the same one, so a customer can retry. */
export async function startPayment(orderId: string, customer: AuthUser) {
  const order = await findVisibleOrder(orderId, customer);
  if (order.status !== 'pending') {
    throw new AppError(409, `An order that is ${order.status} cannot be paid`);
  }
  if (order.reservationExpiresAt && order.reservationExpiresAt <= new Date()) {
    await withTransaction((session) => settlePayment(orderId, 'payment_failed', session));
    throw new AppError(409, 'The time to pay for this order has ended. Please order again.');
  }
  const payment =
    (await paymentRepository.findPayment(orderId)) ??
    (await createPayment(orderId, order.orderNumber, order.totalPaise, order.currency));
  return {
    payment: toPayment(payment),
    keyId: razorpay.getKeyId(),
    orderNumber: order.orderNumber,
    expiresAt: order.reservationExpiresAt ?? null,
  };
}

async function createPayment(
  orderId: string,
  orderNumber: string,
  amountPaise: number,
  currency: string,
): Promise<PaymentDocument> {
  const razorpayOrderId = await razorpay.createRazorpayOrder({
    orderId,
    amountPaise,
    currency,
    // Razorpay rejects a repeated receipt. The random part lets us try again after a crash.
    receipt: `${orderNumber}-${randomBytes(4).toString('hex')}`,
  });
  try {
    return await paymentRepository.insertPayment({
      orderId,
      razorpayOrderId,
      amountPaise,
      currency,
    });
  } catch (err) {
    // A simultaneous request saved its payment first. Ours was never shown to anyone.
    const existing = isDuplicateKeyError(err) && (await paymentRepository.findPayment(orderId));
    if (!existing) throw err;
    return existing;
  }
}

/**
 * The only place an order becomes paid. The webhook and the browser's return both end here,
 * in any order and any number of times. Returns the order ID when a refund must be sent.
 */
async function applyCapture(
  captured: razorpay.RazorpayPayment,
  source: 'webhook' | 'browser',
  session: ClientSession,
): Promise<string | null> {
  const payment =
    captured.order_id &&
    (await paymentRepository.findPaymentBy({ razorpayOrderId: captured.order_id }, session));
  if (!payment) {
    logger.warn({ razorpayPaymentId: captured.id }, 'Payment for an unknown order ignored');
    return null;
  }
  const orderId = payment.id as string;
  const reportProblem = async (reason: string) => {
    logger.error({ orderId, razorpayPaymentId: captured.id, reason }, 'Refund this payment by hand');
    // The webhook arrives once for every payment, but a browser can ask again and again.
    if (source === 'browser') return;
    const details = { reason, razorpayPaymentId: captured.id, amountPaise: captured.amount };
    await recordActivity(
      { action: 'payment.needs_attention', actorId: null, targetId: orderId, details },
      session,
    );
  };
  if (captured.amount !== payment.amountPaise || captured.currency !== payment.currency) {
    await reportProblem('The amount does not match the order');
    return null;
  }
  if (payment.status !== 'created') {
    if (payment.razorpayPaymentId !== captured.id) {
      await reportProblem('The order was already paid');
    }
    return null;
  }

  await recordActivity(
    {
      action: 'payment.captured',
      actorId: null,
      targetId: orderId,
      details: { razorpayPaymentId: captured.id, amountPaise: captured.amount },
    },
    session,
  );
  const order = await findOrder(orderId, undefined, session);
  if (order?.status === 'pending') {
    // Even past the time limit: a pending order still holds its stock.
    await paymentRepository.recordCapture(orderId, captured.id, 'paid', session);
    await settlePayment(orderId, 'confirmed', session);
    return null;
  }
  // Cancelled or expired before the money arrived. The stock may be gone, so give it back.
  await paymentRepository.recordCapture(orderId, captured.id, 'refund_pending', session);
  await recordActivity(
    { action: 'payment.refund_requested', actorId: null, targetId: orderId },
    session,
  );
  return orderId;
}

/**
 * Called by the browser after paying. Its word is not enough: we check the signature, then
 * ask Razorpay directly whether the money was captured.
 */
export async function verifyPayment(
  orderId: string,
  input: VerifyPaymentInput,
  customer: AuthUser,
): Promise<Payment> {
  await findVisibleOrder(orderId, customer);
  const payment = await paymentRepository.findPayment(orderId);
  if (!payment) throw new AppError(404, 'Payment not found');

  // Uses our own saved order ID, so a signature from another order cannot be reused.
  const { razorpay_payment_id: paymentId, razorpay_signature: signature } = input;
  if (!razorpay.isCheckoutSignatureValid(payment.razorpayOrderId, paymentId, signature)) {
    throw new AppError(400, 'Invalid payment signature');
  }
  const current = await razorpay.fetchRazorpayPayment(paymentId);
  // Not captured yet: the webhook will finish it.
  if (current.status === 'captured' && current.order_id === payment.razorpayOrderId) {
    const refundOrderId = await withTransaction((session) => applyCapture(current, 'browser', session));
    if (refundOrderId) startRefund(refundOrderId);
  }
  return getPayment(orderId, customer);
}

/** Handles one webhook. Returning normally tells Razorpay not to send it again. */
export async function handleWebhook(
  rawBody: Buffer,
  signature: string,
  eventId: string | undefined,
): Promise<void> {
  if (!razorpay.isWebhookSignatureValid(rawBody, signature)) {
    throw new AppError(400, 'Invalid webhook signature');
  }
  const { event, payload } = webhookSchema.parse(JSON.parse(rawBody.toString('utf8')));
  if (!Object.hasOwn(webhookPayloads, event)) return; // an event we do not use

  try {
    const refundOrderId = await withTransaction(async (session) => {
      // Saved together with the effect below: both happen, or neither.
      const id = eventId ?? hashToken(rawBody.toString('utf8'));
      await paymentRepository.insertWebhookEvent(id, event, session);
      return applyEvent(event as keyof typeof webhookPayloads, payload, session);
    });
    // After saving, and not awaited: Razorpay expects an answer within 5 seconds.
    if (refundOrderId) startRefund(refundOrderId);
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    logger.info({ eventId, event }, 'Repeated webhook ignored');
  }
}

async function applyEvent(
  event: keyof typeof webhookPayloads,
  payload: unknown,
  session: ClientSession,
): Promise<string | null> {
  if (event === 'payment.captured') {
    const { payment } = webhookPayloads[event].parse(payload);
    return applyCapture(payment.entity, 'webhook', session);
  }
  if (event === 'payment.failed') {
    const { entity } = webhookPayloads[event].parse(payload).payment;
    if (entity.order_id) {
      const reason = entity.error_description ?? 'Payment failed';
      const orderId = await paymentRepository.recordFailedAttempt(
        entity.order_id,
        reason,
        session,
      );
      if (orderId) {
        await recordActivity(
          { action: 'payment.failed', actorId: null, targetId: orderId, details: { reason } },
          session,
        );
      }
    }
    return null;
  }

  const { entity: refund } = webhookPayloads[event].parse(payload).refund;
  const payment = await paymentRepository.findPaymentBy(
    { razorpayPaymentId: refund.payment_id },
    session,
  );
  if (!payment) return null;
  if (refund.amount !== payment.amountPaise) {
    logger.warn({ orderId: payment.id }, 'Partial refund ignored: we only make full refunds');
    return null;
  }
  const status = event === 'refund.processed' ? 'processed' : 'failed';
  await saveRefundResult(payment.id, { id: refund.id, status }, session);
  return null;
}
