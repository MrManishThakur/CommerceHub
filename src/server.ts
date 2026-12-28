import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp } from './app';
import { connectDatabase, disconnectDatabase } from './config/database';
import { env } from './config/env';
import { logger } from './config/logger';
import { createShutdown } from './utils/graceful-shutdown';

const server = createServer(createApp());

const shutdown = createShutdown({
  server,
  closeResources: disconnectDatabase,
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
  server.listen(env.PORT);
  await once(server, 'listening'); // rejects if the port is already in use
  logger.info({ port: env.PORT }, 'API listening');
}

start().catch((err: unknown) => {
  logger.fatal({ err }, 'Startup failed');
  void shutdown('startup failure', 1);
});
