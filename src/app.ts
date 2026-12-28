import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler } from './middleware/error-handler';
import { notFound } from './middleware/not-found';
import { requestLogger } from './middleware/request-logger';
import { healthRoutes } from './modules/health/health.routes';

/** Builds the app without opening a port or a database connection. */
export function createApp(): Express {
  const app = express();

  // Order matters: log first so that every later failure is recorded.
  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGINS }));
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/v1/health', healthRoutes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
