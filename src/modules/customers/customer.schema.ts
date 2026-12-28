import { z } from 'zod';
import { idParamsSchema, objectIdSchema } from '../../utils/validation';
import { emailSchema, nameSchema, phoneSchema } from '../users/user.schema';

const text = (max: number) => z.string().trim().min(1).max(max);

export const addressSchema = z
  .strictObject({
    fullName: nameSchema,
    phone: phoneSchema,
    line1: text(200),
    line2: z.string().trim().max(200).default(''),
    city: text(100),
    state: text(100),
    postalCode: text(12),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, 'Use a two-letter country code, such as IN')
      .default('IN'),
  })
  .refine(({ country, postalCode }) => country !== 'IN' || /^[1-9]\d{5}$/.test(postalCode), {
    path: ['postalCode'],
    message: 'An Indian PIN code has 6 digits',
  });

export const createCustomerSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  phone: phoneSchema.optional(),
});

export const updateCustomerSchema = z
  .strictObject({ name: nameSchema, phone: phoneSchema.nullable() })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Provide at least one field to change');

export const addressParamsSchema = z.object({ addressId: idParamsSchema.shape.id });
export const defaultAddressSchema = z.strictObject({ addressId: objectIdSchema });

export type AddressInput = z.infer<typeof addressSchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
