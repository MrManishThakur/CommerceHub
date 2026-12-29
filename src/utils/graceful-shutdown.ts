import type { Server } from 'node:http';
import type { Logger } from 'pino';

interface ShutdownOptions {
  /** Left out by the worker, which has no HTTP server. */
  server?: Server;
  /** Ends connections that would otherwise stay open and keep the server from closing. */
  closeConnections?: () => void;
  closeResources: () => Promise<void>;
  timeoutMs: number;
  logger: Pick<Logger, 'info' | 'error'>;
  exit?: (code: number) => void;
}

/**
 * Stops accepting connections, lets running requests finish, then closes the databases.
 * The order matters: closing the database first would break requests still in progress.
 */
export function createShutdown(options: ShutdownOptions) {
  const { server, closeConnections, closeResources, timeoutMs, logger, exit = process.exit } = options;
  let started = false;

  return async (reason: string, exitCode = 0): Promise<void> => {
    if (started) return;
    started = true;
    logger.info({ reason }, 'Shutting down');

    const forceExit = setTimeout(() => {
      logger.error('Shutdown timed out, forcing exit');
      exit(1);
    }, timeoutMs);

    try {
      if (server?.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
          closeConnections?.();
        });
      }
      await closeResources();
      clearTimeout(forceExit);
      logger.info('Shutdown complete');
      exit(exitCode);
    } catch (err) {
      clearTimeout(forceExit);
      logger.error({ err }, 'Shutdown failed');
      exit(1);
    }
  };
}
