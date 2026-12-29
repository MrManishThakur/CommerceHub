import { z } from 'zod';
import { daySchema, objectIdSchema, paginationSchema } from '../../utils/validation';
import { ACTIVITY_ACTIONS } from './activity.model';

export const listActivitiesSchema = paginationSchema
  .extend({
    action: z.enum(ACTIVITY_ACTIONS).optional(),
    actorId: objectIdSchema.optional(),
    targetId: objectIdSchema.optional(),
    /** Whole days in India. Both are included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['from'],
    message: 'Must not be after "to"',
  });

export type ListActivitiesInput = z.infer<typeof listActivitiesSchema>;
