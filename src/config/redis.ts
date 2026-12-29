import { Redis } from 'ioredis';
import { logger } from './logger';

/** Longer than this, and asking MongoDB is the better choice. */
const COMMAND_TIMEOUT_MS = 500;

let client: Redis | null = null;

/**
 * Redis is optional: this never throws. While Redis is down, commands fail at once and the
 * client keeps reconnecting in the background.
 */
export async function connectRedis(url: string, keyPrefix = ''): Promise<void> {
  const redis = new Redis(url, {
    keyPrefix,
    lazyConnect: true,
    connectTimeout: 5_000,
    commandTimeout: COMMAND_TIMEOUT_MS,
    // Never make a request wait for a lost connection.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });
  client = redis;

  let reported = false; // log each outage once, not every reconnection attempt
  redis.on('ready', () => {
    reported = false;
    logger.info('Redis connected');
  });
  redis.on('error', (err) => {
    if (!reported) logger.warn({ err }, 'Redis unavailable, continuing without it');
    reported = true;
  });
  await redis.connect().catch(() => undefined); // already logged by the error event
}

export async function disconnectRedis(): Promise<void> {
  const redis = client;
  client = null;
  if (!redis) return;
  await redis.quit().catch(() => redis.disconnect());
}

/** False when the API runs without Redis on purpose. */
export function isRedisEnabled(): boolean {
  return client !== null;
}

/** Runs Redis commands. Returns null when Redis cannot answer, so callers must have a plan B. */
export async function tryRedis<T>(work: (redis: Redis) => Promise<T>): Promise<T | null> {
  if (client?.status !== 'ready') return null;
  try {
    return await work(client);
  } catch (err) {
    logger.warn({ err }, 'Redis command failed');
    return null;
  }
}

export async function getRedisStatus(): Promise<'up' | 'down' | 'disabled'> {
  if (!isRedisEnabled()) return 'disabled';
  return (await tryRedis((redis) => redis.ping())) ? 'up' : 'down';
}
