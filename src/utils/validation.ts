import { z } from 'zod';
import { AppError } from './app-error';
import { slugify } from './slug';

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ID');
export const idParamsSchema = z.object({ id: objectIdSchema });

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const slugSchema = z
  .string()
  .max(120)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens');

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function paginationMeta({ page, limit }: { page: number; limit: number }, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

/** Uses the given slug, or makes one from the name. */
export function resolveSlug(name: string, slug?: string): string {
  const result = slug ?? slugify(name);
  if (!result) {
    // For example, a name written entirely in Hindi.
    throw new AppError(400, 'Validation failed', [
      { path: 'slug', message: 'Could not create a slug from this name, please provide one' },
    ]);
  }
  return result;
}
