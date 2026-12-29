import { randomUUID } from 'node:crypto';
import { logger } from '../../config/logger';
import { isRedisEnabled, tryRedis } from '../../config/redis';

/**
 * Every cached entry has the catalog's current version in its key:
 *
 *   products:version          -> 5f0c...
 *   products:5f0c...:id:<id>  -> { ... }
 *
 * A change picks a new version, so no old entry can be found again, and Redis deletes them
 * when they expire. A slow reader is harmless too: it saves old data under the old version.
 */
const VERSION_KEY = 'products:version';
const VERSION_TTL_SECONDS = 24 * 60 * 60;

/** True when a change could not be announced, so entries in Redis may be out of date. */
let missedInvalidation = false;

/** Call this after the change is committed, never inside the transaction. */
export async function invalidateProductCache(): Promise<void> {
  if (!isRedisEnabled()) return;
  missedInvalidation = false;
  const saved = await tryRedis((redis) =>
    redis.set(VERSION_KEY, randomUUID(), 'EX', VERSION_TTL_SECONDS),
  );
  if (!saved) missedInvalidation = true;
}

async function getVersion(): Promise<string | null> {
  if (missedInvalidation) await invalidateProductCache();
  if (missedInvalidation) return null;
  return tryRedis(async (redis) => {
    const version = await redis.get(VERSION_KEY);
    if (version) return version;
    // NX: if two readers get here together, both use the first one's version.
    await redis.set(VERSION_KEY, randomUUID(), 'EX', VERSION_TTL_SECONDS, 'NX');
    return redis.get(VERSION_KEY);
  });
}

/**
 * Returns the cached value, or loads and caches it. Without Redis it only loads.
 * `T` must survive JSON unchanged, so it cannot contain a Date.
 */
export async function cached<T extends object>(
  name: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  // Read before loading. If a change lands in between, we save under a dead version.
  const version = await getVersion();
  if (!version) return load();

  const key = `products:${version}:${name}`;
  const hit = await tryRedis(async (redis) => {
    const json = await redis.get(key);
    return json === null ? null : (JSON.parse(json) as T);
  });
  logger.debug({ name, hit: hit !== null }, 'Product cache');
  if (hit) return hit;

  const value = await load();
  await tryRedis((redis) => redis.set(key, JSON.stringify(value), 'EX', ttlSeconds));
  return value;
}
