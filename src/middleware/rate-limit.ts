import type { Request } from 'express';
import {
  ipKeyGenerator,
  MemoryStore,
  rateLimit,
  type ClientRateLimitInfo,
  type Options,
  type Store,
} from 'express-rate-limit';
import { env } from '../config/env';
import { tryRedis } from '../config/redis';
import { AppError } from '../utils/app-error';
import { hashToken } from '../utils/tokens';

/**
 * Counts in Redis, so all servers share one limit and a restart does not reset it. While
 * Redis is down each server counts in its own memory: a weaker limit, but never none.
 */
class RedisStore implements Store {
  private readonly fallback = new MemoryStore();
  private windowMs = 0;

  constructor(private readonly name: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.fallback.init(options);
  }

  /** Hashed, because the key can contain an email address and any length of user input. */
  private redisKey(key: string): string {
    return `rate-limit:${this.name}:${hashToken(key)}`;
  }

  private async add(key: string, amount: 1 | -1): Promise<ClientRateLimitInfo | null> {
    const redisKey = this.redisKey(key);
    return tryRedis(async (redis) => {
      // One transaction, so a counter can never exist without an expiry time.
      const results = await redis
        .multi()
        .set(redisKey, 0, 'PX', this.windowMs, 'NX')
        .incrby(redisKey, amount)
        .pttl(redisKey)
        .exec();
      const [totalHits, ttlMs] = (results ?? []).slice(1).map(([err, value]) => {
        if (err) throw err;
        return Number(value);
      });
      if (totalHits === undefined || ttlMs === undefined) throw new Error('No rate limit result');
      return { totalHits, resetTime: new Date(Date.now() + ttlMs) };
    });
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    return (await this.add(key, 1)) ?? this.fallback.increment(key);
  }

  async decrement(key: string): Promise<void> {
    if (!(await this.add(key, -1))) await this.fallback.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    await this.fallback.resetKey(key);
    await tryRedis((redis) => redis.del(this.redisKey(key)));
  }
}

const shared = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: () => {
    throw new AppError(429, 'Too many attempts. Please try again later.');
  },
} as const;

/**
 * Limits all requests from one IP address. Each server counts in its own memory, because
 * counting every request in Redis would use up a free plan.
 */
export function createApiLimiter() {
  return rateLimit({ ...shared, windowMs: 60_000, limit: env.RATE_LIMIT_PER_MINUTE });
}

/** The same limit for opening live connections, which do not pass through Express. */
export function createConnectionLimiter(): (ip: string) => Promise<boolean> {
  const store = new MemoryStore();
  store.init({ windowMs: 60_000 } as Options);
  return async (ip) =>
    (await store.increment(ipKeyGenerator(ip))).totalHits <= env.RATE_LIMIT_PER_MINUTE;
}

/**
 * Limits reset emails to one address, from any IP address, so nobody can flood an inbox. It
 * also counts unknown addresses, so it does not reveal who has an account.
 */
export function createResetLimiter() {
  return rateLimit({
    ...shared,
    limit: 5,
    store: new RedisStore('reset'),
    keyGenerator: (req: Request) => String(req.body?.email).trim().toLowerCase(),
  });
}

/** Limits all sensitive auth requests from one IP address. */
export function createAuthLimiter() {
  return rateLimit({ ...shared, limit: 50, store: new RedisStore('auth') });
}

/** Limits failed logins for one account from one IP address. */
export function createLoginLimiter() {
  return rateLimit({
    ...shared,
    limit: 5,
    store: new RedisStore('login'),
    skipSuccessfulRequests: true,
    keyGenerator: (req: Request) => {
      const email = String(req.body?.email).trim().toLowerCase();
      return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
    },
  });
}
