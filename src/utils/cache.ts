import { logger } from '../config/logger';
import { tryRedis } from '../config/redis';

/**
 * Returns the value saved in Redis, or loads and saves it. Without Redis it only loads.
 * `T` must survive JSON unchanged, so it cannot contain a Date.
 */
export async function remember<T extends object>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const hit = await tryRedis(async (redis) => {
    const json = await redis.get(key);
    return json === null ? null : (JSON.parse(json) as T);
  });
  logger.debug({ key, hit: hit !== null }, 'Cache');
  if (hit) return hit;

  const value = await load();
  await tryRedis((redis) => redis.set(key, JSON.stringify(value), 'EX', ttlSeconds));
  return value;
}
