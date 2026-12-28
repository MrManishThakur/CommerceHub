import { randomUUID } from 'node:crypto';
import os from 'node:os';
import mongoose from 'mongoose';
import { env } from '../../src/config/env';

/** Gives each test file its own database, so files can run in parallel. */
export async function connectTestDatabase(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, {
    dbName: `test-${randomUUID()}`,
    // Below Jest's 5 s limit, so a failure shows the real connection error.
    serverSelectionTimeoutMS: 4_000,
    // The driver loads `os` with import(), which Jest blocks. MongoDB then rejects the
    // connection. Remove this once NODE-7832 is fixed in the driver.
    runtimeAdapters: { os },
  });
  // Unique indexes must exist before a test relies on them.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

export async function dropTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}
