import { Queue, type JobsOptions } from 'bullmq';
import { logger } from '../config/logger';

export const QUEUE_NAME = 'jobs';

/**
 * Every job and its data. Only IDs, never tokens or personal details: Redis keeps failed
 * jobs, and a job must act on the current state of MongoDB, not on an old copy.
 */
export interface Jobs {
  'send-notification': { id: string };
  'send-password-reset': { userId: string };
  'send-refund': { orderId: string };
  /** Scheduled: finds unfinished work in MongoDB. */
  sweep: object;
  'cart-reminders': object;
  'sales-report': object;
}
export type JobName = keyof Jobs;

export interface QueueConfig {
  url: string;
  prefix?: string;
  /** Wait before the first retry. It doubles after every failure. */
  retryDelayMs?: number;
}

/** Until the first connection BullMQ waits without a limit, so we set one. */
const ADD_TIMEOUT_MS = 2_000;

let queue: Queue | null = null;

export function connectQueue({ url, prefix = 'bull', retryDelayMs = 30_000 }: QueueConfig): Queue {
  queue = new Queue(QUEUE_NAME, {
    prefix,
    // After a lost connection, adding a job fails at once instead of waiting.
    connection: { url, enableOfflineQueue: false, maxRetriesPerRequest: 0 },
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: retryDelayMs },
      removeOnComplete: true,
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 1_000 }, // kept for investigation
    },
  });
  queue.on('error', (err) => logger.debug({ err }, 'Queue connection error'));
  return queue;
}

export async function closeQueue(): Promise<void> {
  const closing = queue;
  queue = null;
  await closing?.close();
}

export function isQueueEnabled(): boolean {
  return queue !== null;
}

/**
 * Adds a job. Returns false when that is not possible, so callers must have a plan B.
 * A job whose `jobId` is already in the queue is ignored. After "false" the job may still
 * be added later, which is harmless because every job can safely run twice.
 */
export async function enqueue<N extends JobName>(
  name: N,
  data: Jobs[N],
  options: Pick<JobsOptions, 'jobId' | 'attempts'> = {},
): Promise<boolean> {
  if (!queue) return false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Redis is not connected')), ADD_TIMEOUT_MS);
  });
  try {
    await Promise.race([queue.add(name, data, options), timeout]);
    return true;
  } catch (err) {
    logger.warn({ err, job: name }, 'Job not queued');
    return false;
  } finally {
    clearTimeout(timer);
  }
}
