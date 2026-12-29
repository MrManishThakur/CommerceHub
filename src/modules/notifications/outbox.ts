import type { ClientSession } from 'mongoose';
import { logger } from '../../config/logger';
import { enqueue, isQueueEnabled } from '../../queues/queue';
import { NotificationModel, type NotificationDocument, type NotificationKind } from './notification.model';

const LOCK_MS = 5 * 60_000; // much longer than the mail server timeouts
const MAX_AGE_MS = 3 * 24 * 60 * 60_000; // after a long outage, old news is not worth an email
const WAKE_DELAY_MS = 500;
const BATCH_SIZE = 200;

/**
 * Promises an email. With a session, the promise is saved only if the transaction is.
 * `once` tells events apart: the same kind, refId and `once` create only one email.
 */
export async function addNotification(
  event: { kind: NotificationKind; refId: string; detail?: string; once: string },
  session: ClientSession | null = null,
): Promise<void> {
  const { once, ...fields } = event;
  await NotificationModel.updateOne(
    { _id: [event.kind, event.refId, once].join('-') },
    { $setOnInsert: fields },
    { upsert: true },
  ).session(session);
  wakeOutbox();
}

let timer: NodeJS.Timeout | undefined;

/**
 * Looks in the outbox shortly after an event, when its transaction has normally finished.
 * This only makes emails fast. If it is too early or the process stops, the sweep job
 * finds them later.
 */
function wakeOutbox(): void {
  if (timer || !isQueueEnabled()) return;
  timer = setTimeout(() => {
    timer = undefined;
    dispatchNotifications().catch((err: unknown) => {
      logger.warn({ err }, 'Outbox not dispatched, the next sweep will retry');
    });
  }, WAKE_DELAY_MS).unref();
}

/** Queues every waiting email. Safe to repeat: a job with the same ID is not added twice. */
export async function dispatchNotifications(): Promise<void> {
  const now = Date.now();
  const waiting = await NotificationModel.find({
    status: 'pending',
    createdAt: { $gt: new Date(now - MAX_AGE_MS) },
    $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date(now) } }],
  })
    .sort({ createdAt: 1 })
    .limit(BATCH_SIZE)
    .select('_id')
    .lean();
  for (const { _id: id } of waiting) {
    if (!(await enqueue('send-notification', { id }, { jobId: id }))) return; // Redis is down
  }
}

/** Gives one worker the right to send. Returns null when it is sent or being sent. */
export async function claimNotification(id: string): Promise<NotificationDocument | null> {
  const now = Date.now();
  return NotificationModel.findOneAndUpdate(
    {
      _id: id,
      status: 'pending',
      $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date(now) } }],
    },
    { lockedUntil: new Date(now + LOCK_MS) },
    { returnDocument: 'after' },
  );
}

export async function unlockNotification(id: string): Promise<void> {
  await NotificationModel.updateOne({ _id: id }, { lockedUntil: null });
}

export async function finishNotification(
  id: string,
  status: 'sent' | 'skipped' | 'failed',
): Promise<void> {
  await NotificationModel.updateOne({ _id: id, status: 'pending' }, { status, lockedUntil: null });
}
