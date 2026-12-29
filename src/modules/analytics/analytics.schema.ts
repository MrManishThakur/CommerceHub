import { z } from 'zod';
import { addDays, addMonths, getIndiaDate } from '../../utils/india-time';
import { daySchema } from '../../utils/validation';

/** Days or months in India, such as 2026-01-31 or 2026-01. Both ends are included. */
export interface DayRange {
  from: string;
  to: string;
}
export type MonthRange = DayRange;

const MAX_DAYS = 366;
const MAX_MONTHS = 36;

const range = { from: daySchema.optional(), to: daySchema.optional() };
/** Without dates: the last 30 days, including today. */
const fillDays = ({ from, to = getIndiaDate() }: Partial<DayRange>): DayRange => ({
  from: from ?? addDays(to, -29),
  to,
});

const inOrder = ({ from, to }: DayRange) => from <= to;
const orderError = { path: ['from'], message: 'Must not be after "to"' };
const shortEnough = ({ from, to }: DayRange) => to < addDays(from, MAX_DAYS);
const lengthError = { path: ['to'], message: `Choose at most ${MAX_DAYS} days` };

export const summarySchema = z
  .object(range)
  .transform(fillDays)
  .refine(inOrder, orderError)
  .refine(shortEnough, lengthError);

export const topProductsSchema = z
  .object({ ...range, limit: z.coerce.number().int().min(1).max(50).default(10) })
  .transform(({ limit, ...days }) => ({ ...fillDays(days), limit }))
  .refine(inOrder, orderError)
  .refine(shortEnough, lengthError);

const monthSchema = z
  .string()
  .regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-01');

/** Without months: the last 12, including this one. */
export const monthlySalesSchema = z
  .object({ from: monthSchema.optional(), to: monthSchema.optional() })
  .transform(({ from, to = getIndiaDate().slice(0, 7) }): MonthRange => ({
    from: from ?? addMonths(to, -11),
    to,
  }))
  .refine(inOrder, orderError)
  .refine(({ from, to }) => to < addMonths(from, MAX_MONTHS), {
    path: ['to'],
    message: `Choose at most ${MAX_MONTHS} months`,
  });

export type TopProductsInput = z.infer<typeof topProductsSchema>;
