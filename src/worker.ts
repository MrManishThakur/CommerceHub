import { connectDatabase, disconnectDatabase } from './config/database';
import { env } from './config/env';
import { logger } from './config/logger';
import { connectRedis, disconnectRedis } from './config/redis';
import { startScheduler, stopScheduler } from './jobs/scheduler';
import { startWorker, stopWorker } from './jobs/worker';
import { closeQueue, connectQueue } from './queues/queue';
import { createShutdown } from './utils/graceful-shutdown';

/** Runs background jobs without the API. Use it with RUN_WORKER=false on the API servers. */
const shutdown = createShutdown({
  closeResources: async () => {
    await Promise.all([stopScheduler(), stopWorker()]);
    await closeQueue();
    await Promise.all([disconnectDatabase(), disconnectRedis()]);
  },
  timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  logger,
});

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  void shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'Unhandled rejection');
  void shutdown('unhandledRejection', 1);
});

async function start(): Promise<void> {
  const url = env.REDIS_URL;
  if (!url) throw new Error('The worker needs REDIS_URL');
  await connectDatabase(env.MONGODB_URI);
  await connectRedis(url); // jobs also clear the product cache
  connectQueue({ url });
  startWorker({ url });
  startScheduler();
  logger.info('Worker started');
}

start().catch((err: unknown) => {
  logger.fatal({ err }, 'Startup failed');
  void shutdown('startup failure', 1);
});
