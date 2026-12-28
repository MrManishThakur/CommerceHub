import { z } from 'zod';
import { objectIdSchema } from '../../utils/validation';

export const ADJUSTMENT_REASONS = ['received', 'returned', 'damaged', 'lost', 'correction'] as const;

const MAX_QUANTITY = 1_000_000;

export const productIdParamsSchema = z.object({ productId: objectIdSchema });

export const adjustStockSchema = z.strictObject({
  /** The change, not the new total: 10 adds ten, -3 removes three. */
  quantity: z
    .number()
    .int()
    .min(-MAX_QUANTITY)
    .max(MAX_QUANTITY)
    .refine((quantity) => quantity !== 0, 'Must not be zero'),
  reason: z.enum(ADJUSTMENT_REASONS),
  note: z.string().trim().min(1).max(500).optional(),
});

export const inventorySettingsSchema = z.strictObject({
  lowStockThreshold: z.number().int().min(0).max(MAX_QUANTITY),
});

export type AdjustStockInput = z.infer<typeof adjustStockSchema>;
