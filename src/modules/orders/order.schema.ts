import { z } from 'zod';
import { objectIdSchema, paginationSchema } from '../../utils/validation';
import { ORDER_STATUSES } from './order.status';

export const checkoutSchema = z.strictObject({
  addressId: objectIdSchema,
  /** The total the customer saw. Checkout stops if the real total is different. */
  expectedTotalPaise: z.number().int().min(1),
});

export const idempotencyKeySchema = z.object({
  'idempotency-key': z
    .string('Send an Idempotency-Key header, such as a new UUID for each checkout')
    .regex(/^[\w-]{16,64}$/, 'Use 16 to 64 letters, numbers, hyphens or underscores'),
});

export const listOrdersSchema = paginationSchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  orderNumber: z.string().trim().toUpperCase().min(1).max(20).optional(),
  /** Staff only. Customers always see just their own orders. */
  customerId: objectIdSchema.optional(),
});

const note = z.string().trim().min(1).max(500).optional();

/** Confirming needs a verified payment, and cancelling has its own route. */
export const updateStatusSchema = z.strictObject({
  status: z.enum(['processing', 'shipped', 'delivered']),
  note,
});

export const cancelOrderSchema = z.strictObject({ reason: note });

export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type ListOrdersInput = z.infer<typeof listOrdersSchema>;
export type UpdateStatusInput = z.infer<typeof updateStatusSchema>;
