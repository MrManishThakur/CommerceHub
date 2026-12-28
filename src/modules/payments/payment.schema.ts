import { z } from 'zod';
import { paymentEntitySchema, refundEntitySchema } from './razorpay.client';

/** Exactly what Razorpay's payment window hands to the browser. */
export const verifyPaymentSchema = z.strictObject({
  razorpay_payment_id: z.string().regex(/^pay_\w{1,40}$/),
  razorpay_order_id: z.string().max(60),
  razorpay_signature: z.string().max(200),
});

const refundEvent = z.object({ refund: z.object({ entity: refundEntitySchema }) });
const paymentEvent = z.object({ payment: z.object({ entity: paymentEntitySchema }) });

export const webhookSchema = z.object({ event: z.string(), payload: z.unknown() });
export const webhookPayloads = {
  'payment.captured': paymentEvent,
  'payment.failed': paymentEvent,
  'refund.processed': refundEvent,
  'refund.failed': refundEvent,
};

export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
