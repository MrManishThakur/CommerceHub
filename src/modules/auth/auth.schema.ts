import { z } from 'zod';
import { emailSchema, passwordSchema } from '../users/user.schema';

export const loginSchema = z.strictObject({
  email: emailSchema,
  // No minimum here, so old passwords keep working if the rules change.
  password: z.string().min(1).max(128),
});

export const forgotPasswordSchema = z.strictObject({ email: emailSchema });

export const resetPasswordSchema = z.strictObject({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
