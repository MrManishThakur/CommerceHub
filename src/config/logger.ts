import { pino } from 'pino';
import { env } from './env';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  // Readable logs locally, JSON in production so hosting tools can search them.
  ...(env.NODE_ENV === 'development' && { transport: { target: 'pino-pretty' } }),
});
