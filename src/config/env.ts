import { existsSync } from 'node:fs';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\/.+/, 'Must be a MongoDB connection string'),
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
  // Anyone who knows this secret can create valid tokens for any user, including admins.
  JWT_SECRET: z.string().min(32, 'Must have at least 32 characters'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  SMTP_URL: z.string().regex(/^smtps?:\/\/.+/, 'Must be an smtp:// or smtps:// URL'),
  EMAIL_FROM: z.string().min(1).default('CommerceHub <no-reply@commercehub.local>'),
  /** Frontend address, used to build links in emails. */
  APP_URL: z.url().default('http://localhost:3000'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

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
