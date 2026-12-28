import mongoose, { type ClientSession } from 'mongoose';
import { logger } from './logger';

const PING_TIMEOUT_MS = 2_000;

mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
mongoose.connection.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));

export async function connectDatabase(uri: string): Promise<void> {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
  logger.info('MongoDB connected');
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

/** Saves every write made with `session`, or none of them. The callback may run more than once. */
export async function withTransaction(work: (session: ClientSession) => Promise<void>): Promise<void> {
  await mongoose.connection.transaction(work);
}

export function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof mongoose.mongo.MongoServerError && err.code === 11000;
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
