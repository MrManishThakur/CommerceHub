import { isDatabaseUp } from '../../config/database';
import { getRedisStatus } from '../../config/redis';
import { AppError } from '../../utils/app-error';

/** Redis is only reported: the API works without it, so it must not cause a 503. */
export async function getHealth() {
  const [databaseUp, redis] = await Promise.all([isDatabaseUp(), getRedisStatus()]);
  if (!databaseUp) {
    throw new AppError(503, 'Service unavailable', [{ path: 'database', message: 'down' }]);
  }
  return { status: 'ok', database: 'up', redis, uptimeSeconds: Math.floor(process.uptime()) };
}
