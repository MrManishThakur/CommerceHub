import { UnrecoverableError, Worker, type Queue } from 'bullmq';
import { logger } from '../config/logger';
import { finishNotification } from '../modules/notifications/outbox';
import { QUEUE_NAME, type Jobs } from '../queues/queue';
import { INDIA_TIME_ZONE } from '../utils/india-time';
import { processJob } from './processor';

const MINUTE_MS = 60_000;

let worker: Worker | null = null;

/** Several servers may call this: a schedule with the same ID exists only once. */
async function saveSchedules(queue: Queue): Promise<void> {
  // The next run is the retry, so failed scheduled jobs are not repeated early.
  const opts = { attempts: 1 };
  await queue.upsertJobScheduler('sweep', { every: 5 * MINUTE_MS }, { name: 'sweep', opts });
  await queue.upsertJobScheduler(
    'cart-reminders',
    { every: 60 * MINUTE_MS },
    { name: 'cart-reminders', opts },
  );
  await queue.upsertJobScheduler(
    'sales-report',
    { pattern: '0 6 * * *', tz: INDIA_TIME_ZONE },
    { name: 'sales-report', opts: { attempts: 5 } },
  );
}

export function startWorker(queue: Queue, { url, prefix = 'bull' }: { url: string; prefix?: string }): Worker {
  worker = new Worker(QUEUE_NAME, (job) => processJob(job.name, job.data), {
    prefix,
    // Unlike the queue, a worker should wait for Redis to come back.
    connection: { url, maxRetriesPerRequest: null },
    concurrency: 5,
    // Free Redis plans count commands, and an idle worker polls. New jobs still start at
    // once, because Redis wakes the worker. After a crash, unfinished jobs wait 5 minutes.
    drainDelay: 60,
    stalledInterval: 5 * MINUTE_MS,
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
    saveSchedules(queue).catch((err: unknown) => logger.error({ err }, 'Schedules not saved'));
  });
  return worker;
}

/** Lets running jobs finish first. */
export async function stopWorker(): Promise<void> {
  const closing = worker;
  worker = null;
  await closing?.close();
}
