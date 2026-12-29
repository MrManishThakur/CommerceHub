import mongoose, { type ClientSession } from 'mongoose';
import { AppError } from '../utils/app-error';
import { logger } from './logger';

const PING_TIMEOUT_MS = 2_000;

mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
mongoose.connection.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));

export async function connectDatabase(uri: string): Promise<void> {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
  await ensureIndexes();
  logger.info('MongoDB connected');
}

/**
 * Waits until every index exists. Without the unique ones, the first requests to a new
 * database could create duplicate accounts or orders. Fails if an index cannot be built.
 */
export async function ensureIndexes(): Promise<void> {
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

const commitCallbacks = new WeakMap<ClientSession, (() => void)[]>();

/** Saves every write made with `session`, or none of them. The callback may run more than once. */
export async function withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  let callbacks: (() => void)[] = [];
  const result = await mongoose.connection.transaction((session) => {
    callbacks = []; // a retry starts over, so forget what the failed attempt planned
    commitCallbacks.set(session, callbacks);
    return work(session);
  });
  for (const callback of callbacks) {
    try {
      callback();
    } catch (err) {
      logger.error({ err }, 'Work after a commit failed'); // the data is saved, so carry on
    }
  }
  return result;
}

/**
 * Runs `callback` once, after the transaction is saved, and never if it is rolled back. It
 * is lost if the process stops in between. For anything that must happen, use the outbox.
 */
export function afterCommit(session: ClientSession, callback: () => void): void {
  const callbacks = commitCallbacks.get(session);
  if (!callbacks) throw new Error('afterCommit needs a session from withTransaction');
  callbacks.push(callback);
}

export function isDuplicateKeyError(err: unknown): err is mongoose.mongo.MongoServerError {
  return err instanceof mongoose.mongo.MongoServerError && err.code === 11000;
}

/** Runs a write and turns a unique index violation into a 409 that names the field. */
export async function rejectDuplicates<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const field = Object.keys(err.keyPattern ?? {})[0] ?? 'value';
    throw new AppError(409, `This ${field} is already in use`, [
      { path: field, message: 'Already in use' },
    ]);
  }
}

/** Sends a real command, because a cached connection state can be out of date. */
export async function isDatabaseUp(): Promise<boolean> {
  const { db, readyState } = mongoose.connection;
  if (!db || readyState !== mongoose.ConnectionStates.connected) return false;
  try {
    await db.command({ ping: 1 }, { timeoutMS: PING_TIMEOUT_MS });
    return true;
  } catch (err) {
    logger.warn({ err }, 'MongoDB ping failed');
    return false;
  }
}
