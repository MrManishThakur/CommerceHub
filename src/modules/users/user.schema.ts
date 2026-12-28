import { z } from 'zod';
import { paginationSchema } from '../../utils/validation';
import { ROLES } from './user.model';

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
// Length matters more than symbols. The maximum stops huge inputs from wasting CPU.
export const passwordSchema = z.string().min(12).max(128);

export const nameSchema = z.string().trim().min(1).max(100);
export const phoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, 'Use international format, such as +919876543210');

/** Strict: an unexpected field such as `role` is rejected, not silently ignored. */
export const registerSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
});

/** Customers register themselves, so admins create only staff accounts here. */
export const createStaffSchema = registerSchema.extend({
  role: z.enum(ROLES).exclude(['customer']),
});

export const updateUserSchema = z
  .strictObject({ role: z.enum(ROLES).exclude(['customer']), isActive: z.boolean() })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Provide at least one field to change');

const statusFilter = z.enum(['active', 'disabled']).optional();
const searchText = z.string().trim().min(2).max(100).optional();

export const listCustomersSchema = paginationSchema.extend({ q: searchText, status: statusFilter });
export const listUsersSchema = listCustomersSchema.extend({ role: z.enum(ROLES).optional() });

export type ListUsersInput = z.infer<typeof listUsersSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
