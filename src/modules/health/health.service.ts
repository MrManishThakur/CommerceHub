import { isDatabaseUp } from '../../config/database';
import { AppError } from '../../utils/app-error';

export async function getHealth() {
  if (!(await isDatabaseUp())) {
    throw new AppError(503, 'Service unavailable', [{ path: 'database', message: 'down' }]);
  }
  return { status: 'ok', database: 'up', uptimeSeconds: Math.floor(process.uptime()) };
}
