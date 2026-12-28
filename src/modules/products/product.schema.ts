import { z } from 'zod';
import { objectIdSchema, paginationSchema, slugSchema } from '../../utils/validation';

const MAX_PRICE_PAISE = 1_000_000_000; // ₹1 crore

const productFields = z.strictObject({
  name: z.string().trim().min(1).max(200),
  slug: slugSchema,
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/, 'Use letters, numbers, dots, hyphens and underscores'),
  description: z.string().trim().max(5000),
  pricePaise: z.number().int('Must be a whole number of paise').min(1).max(MAX_PRICE_PAISE),
  categoryId: objectIdSchema,
});

export const createProductSchema = productFields.partial({ slug: true, description: true });

export const updateProductSchema = productFields
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Provide at least one field to change');

export const productStatusSchema = z.strictObject({ isActive: z.boolean() });
export const productSlugParamsSchema = z.object({ slug: slugSchema });

const priceFilter = z.coerce.number().int().min(0).max(MAX_PRICE_PAISE).optional();

export const listProductsSchema = paginationSchema
  .extend({
    q: z.string().trim().min(1).max(100).optional(),
    categoryId: objectIdSchema.optional(),
    minPrice: priceFilter,
    maxPrice: priceFilter,
    status: z.enum(['active', 'inactive', 'all']).default('active'),
    /** Defaults to relevance when searching, otherwise newest first. */
    sort: z.enum(['newest', 'price_asc', 'price_desc']).optional(),
  })
  .refine(
    ({ minPrice, maxPrice }) =>
      minPrice === undefined || maxPrice === undefined || minPrice <= maxPrice,
    { path: ['minPrice'], message: 'Must not be greater than maxPrice' },
  );

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type ListProductsInput = z.infer<typeof listProductsSchema>;
