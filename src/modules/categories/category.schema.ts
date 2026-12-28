import { z } from 'zod';
import { objectIdSchema, slugSchema } from '../../utils/validation';

export const createCategorySchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  slug: slugSchema.optional(),
  /** null means a top-level category. */
  parentId: objectIdSchema.nullable().default(null),
});

export const updateCategorySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    slug: slugSchema,
    parentId: objectIdSchema.nullable(),
  })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Provide at least one field to change');

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
