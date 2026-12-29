import { existsSync } from 'node:fs';
import { z } from 'zod';

/** An empty value in .env counts as not set. */
const optionalSecret = (schema: z.ZodString) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\/.+/, 'Must be a MongoDB connection string'),
  // Without it the API still runs: no caching or order emails, and rate limits
  // are counted per server.
  REDIS_URL: optionalSecret(z.string().regex(/^rediss?:\/\/.+/, 'Must be a Redis URL')),
  /** Run background jobs inside the API process. Turn off when src/worker.ts runs separately. */
  RUN_WORKER: z.stringbool().default(true),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) => value.split(',').map((origin) => origin.trim()).filter(Boolean))
    // An origin is scheme + host + port. A trailing slash or path would silently never match.
    .pipe(
      z.array(
        z.string().refine((origin) => URL.canParse(origin) && new URL(origin).origin === origin, {
          message: 'Each entry must be an exact origin, such as https://shop.example.com',
        }),
      ),
    ),
  /** For one IP address. Failed logins and reset emails have their own, lower limits. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  // Anyone who knows this secret can create valid tokens for any user, including admins.
  JWT_SECRET: z.string().min(32, 'Must have at least 32 characters'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  SMTP_URL: z.string().regex(/^smtps?:\/\/.+/, 'Must be an smtp:// or smtps:// URL'),
  EMAIL_FROM: z.string().min(1).default('CommerceHub <no-reply@commercehub.local>'),
  /** Frontend address, used to build links in emails. */
  APP_URL: z.url().default('http://localhost:3000'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Without these the API still runs, but cannot take payments. Live keys are refused,
  // so this project can never move real money.
  RAZORPAY_KEY_ID: optionalSecret(z.string().regex(/^rzp_test_/, 'Only test keys are allowed')),
  RAZORPAY_KEY_SECRET: optionalSecret(z.string()),
  RAZORPAY_WEBHOOK_SECRET: optionalSecret(z.string().min(16, 'Must have at least 16 characters')),
}).refine(
  (env) =>
    new Set([!env.RAZORPAY_KEY_ID, !env.RAZORPAY_KEY_SECRET, !env.RAZORPAY_WEBHOOK_SECRET])
      .size === 1,
  { path: ['RAZORPAY_KEY_ID'], message: 'Set all three RAZORPAY_ values, or none of them' },
);

export type Env = z.infer<typeof envSchema>;

/** Pure function, so tests can validate any input without touching process.env. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Report names and reasons only. Values may be secrets.
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${details}`);
  }
  return result.data;
}

// Real environment variables win over .env. Tests must not depend on a local .env.
if (process.env.NODE_ENV !== 'test' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const env = parseEnv(process.env);
