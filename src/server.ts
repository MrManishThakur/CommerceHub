import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp } from './app';
import { connectDatabase, disconnectDatabase } from './config/database';
import { env } from './config/env';
import { logger } from './config/logger';
import { connectRedis, disconnectRedis } from './config/redis';
import { startScheduler, stopScheduler } from './jobs/scheduler';
import { startWorker, stopWorker } from './jobs/worker';
import { closeQueue, connectQueue } from './queues/queue';
import { startRealtime, stopRealtime } from './sockets/realtime';
import { createShutdown } from './utils/graceful-shutdown';

const server = createServer(createApp());
startRealtime(server);

const shutdown = createShutdown({
  server,
  closeConnections: stopRealtime,
  closeResources: async () => {
    // Running jobs still need the database.
    await Promise.all([stopScheduler(), stopWorker()]);
    await closeQueue();
    await Promise.all([disconnectDatabase(), disconnectRedis()]);
  },
  timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  logger,
});

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// After an unexpected error the process state is unknown, so stop and let the host restart it.
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  void shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'Unhandled rejection');
  void shutdown('unhandledRejection', 1);
});

async function start(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  if (env.REDIS_URL) {
    await connectRedis(env.REDIS_URL);
    connectQueue({ url: env.REDIS_URL });
    if (env.RUN_WORKER) startWorker({ url: env.REDIS_URL });
  } else {
    logger.warn('REDIS_URL is not set: no caching, and order emails are not sent');
  }
  if (env.RUN_WORKER) startScheduler(); // also closes expired orders without Redis
  server.listen(env.PORT);
  await once(server, 'listening'); // rejects if the port is already in use
  logger.info({ port: env.PORT }, 'API listening');
}

start().catch((err: unknown) => {
  logger.fatal({ err }, 'Startup failed');
  void shutdown('startup failure', 1);
});
