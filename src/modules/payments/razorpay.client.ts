import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../utils/app-error';

const API_URL = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;

const orderSchema = z.object({ id: z.string() });
export const paymentEntitySchema = z.object({
  id: z.string(),
  order_id: z.string().nullable(),
  amount: z.number().int(),
  currency: z.string(),
  status: z.string(),
  error_description: z.string().nullish(),
});
export const refundEntitySchema = z.object({
  id: z.string(),
  payment_id: z.string(),
  amount: z.number().int(),
  status: z.enum(['pending', 'processed', 'failed']),
});

export type RazorpayPayment = z.infer<typeof paymentEntitySchema>;
export type RazorpayRefund = z.infer<typeof refundEntitySchema>;

function getConfig() {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = env;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET || !RAZORPAY_WEBHOOK_SECRET) {
    throw new AppError(503, 'Payments are not configured');
  }
  return {
    keyId: RAZORPAY_KEY_ID,
    keySecret: RAZORPAY_KEY_SECRET,
    webhookSecret: RAZORPAY_WEBHOOK_SECRET,
  };
}

/** Public: the browser needs it to open Razorpay's payment window. */
export const getKeyId = () => getConfig().keyId;

async function call<T>(
  schema: z.ZodType<T>,
  path: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<T> {
  const { keyId, keySecret } = getConfig();
  try {
    const response = await fetch(`${API_URL}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Razorpay replied ${response.status}: ${text.slice(0, 500)}`);
    return schema.parse(JSON.parse(text));
  } catch (err) {
    logger.error({ err, path }, 'Razorpay request failed');
    throw new AppError(502, 'The payment provider is not responding. Please try again.');
  }
}

export async function createRazorpayOrder(order: {
  amountPaise: number;
  currency: string;
  receipt: string;
  orderId: string;
}): Promise<string> {
  const { id } = await call(orderSchema, '/orders', {
    amount: order.amountPaise,
    currency: order.currency,
    receipt: order.receipt,
    notes: { orderId: order.orderId },
  });
  return id;
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPayment> {
  return call(paymentEntitySchema, `/payments/${encodeURIComponent(paymentId)}`);
}

/** Sending the same key again returns the first refund instead of making a second one. */
export async function createRazorpayRefund(
  paymentId: string,
  amountPaise: number,
  idempotencyKey: string,
): Promise<RazorpayRefund> {
  return call(
    refundEntitySchema,
    `/payments/${encodeURIComponent(paymentId)}/refund`,
    { amount: amountPaise },
    { 'X-Refund-Idempotency': idempotencyKey },
  );
}

function matchesHmac(message: string | Buffer, secret: string, signature: string): boolean {
  const expected = Buffer.from(createHmac('sha256', secret).update(message).digest('hex'));
  const actual = Buffer.from(signature);
  // timingSafeEqual needs equal lengths. The length of a SHA-256 signature is not secret.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Proves that Razorpay's payment window produced this result for this order. */
export function isCheckoutSignatureValid(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
): boolean {
  return matchesHmac(`${razorpayOrderId}|${razorpayPaymentId}`, getConfig().keySecret, signature);
}

/** `rawBody` must be the exact bytes received. Parsing and re-encoding would change them. */
export function isWebhookSignatureValid(rawBody: Buffer, signature: string): boolean {
  return matchesHmac(rawBody, getConfig().webhookSecret, signature);
}
