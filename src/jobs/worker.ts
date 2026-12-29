import { UnrecoverableError, Worker } from 'bullmq';
import { logger } from '../config/logger';
import { finishNotification } from '../modules/notifications/outbox';
import { QUEUE_NAME, type Jobs } from '../queues/queue';
import { processJob } from './processor';

let worker: Worker | null = null;

export interface WorkerConfig {
  url: string;
  prefix?: string;
  /** Only for measuring: polls this many times faster. */
  speedUp?: number;
}

export function startWorker({ url, prefix = 'bull', speedUp = 1 }: WorkerConfig): Worker {
  worker = new Worker(QUEUE_NAME, (job) => processJob(job.name, job.data), {
    prefix,
    // Unlike the queue, a worker should wait for Redis to come back.
    connection: { url, maxRetriesPerRequest: null },
    concurrency: 5,
    // Free Redis plans count commands, and an idle worker polls. New jobs still start at
    // once, because Redis wakes the worker. After a crash, unfinished jobs wait 5 minutes.
    drainDelay: 120 / speedUp, // seconds
    stalledInterval: (5 * 60_000) / speedUp,
  });

  worker.on('completed', (job) => logger.debug({ job: job.name, id: job.id }, 'Job completed'));
  worker.on('failed', (job, err) => {
    if (!job) return;
    const isFinal =
      job.attemptsMade >= (job.opts.attempts ?? 1) || err instanceof UnrecoverableError;
    logger[isFinal ? 'error' : 'warn']({ err, job: job.name, id: job.id, isFinal }, 'Job failed');
    if (isFinal && job.name === 'send-notification') {
      finishNotification((job.data as Jobs['send-notification']).id, 'failed').catch(
        (error: unknown) => logger.error({ err: error, id: job.id }, 'Failure not saved'),
      );
    }
  });
  let reported = false;
  worker.on('error', (err) => {
    if (!reported) logger.warn({ err }, 'Worker connection problem, waiting for Redis');
    reported = true;
  });
  worker.on('ready', () => {
    reported = false;
  });
  return worker;
}

/** Lets running jobs finish first. */
export async function stopWorker(): Promise<void> {
  const closing = worker;
  worker = null;
  await closing?.close();
}
