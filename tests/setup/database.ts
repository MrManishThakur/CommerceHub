import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../../src/config/env';

/** Gives each test file its own database, so files can run in parallel. */
export async function connectTestDatabase(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { dbName: `test-${randomUUID()}` });
}

export async function dropTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}
