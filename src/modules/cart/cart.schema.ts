import { z } from 'zod';
import { objectIdSchema } from '../../utils/validation';

export const MAX_ITEM_QUANTITY = 99;
export const MAX_CART_ITEMS = 50;

const quantitySchema = z.number().int().min(1).max(MAX_ITEM_QUANTITY);

/** Strict: a request that includes a price is rejected. */
export const addItemSchema = z.strictObject({
  productId: objectIdSchema,
  quantity: quantitySchema.default(1),
});

export const updateItemSchema = z.strictObject({ quantity: quantitySchema });
export const cartItemParamsSchema = z.object({ productId: objectIdSchema });
