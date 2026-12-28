import { z } from 'zod';
import { ROLES } from './user.model';

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
// Length matters more than symbols. The maximum stops huge inputs from wasting CPU.
export const passwordSchema = z.string().min(12).max(128);

/** Strict: an unexpected field such as `role` is rejected, not silently ignored. */
export const registerSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: passwordSchema,
});

/** Customers register themselves, so admins create only staff accounts here. */
export const createStaffSchema = registerSchema.extend({
  role: z.enum(ROLES).exclude(['customer']),
});

export type RegisterInput = z.infer<typeof registerSchema>;
