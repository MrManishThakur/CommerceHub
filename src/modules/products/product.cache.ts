import { randomUUID } from 'node:crypto';
import { isRedisEnabled, tryRedis } from '../../config/redis';
import { remember } from '../../utils/cache';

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

/** Like `remember`, but forgets everything when a product changes. */
export async function cached<T extends object>(
  name: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  // Read before loading. If a change lands in between, we save under a dead version.
  const version = await getVersion();
  if (!version) return load();
  return remember(`products:${version}:${name}`, ttlSeconds, load);
}
