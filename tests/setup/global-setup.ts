import { MongoMemoryReplSet } from 'mongodb-memory-server';

declare global {
  var __MONGO__: MongoMemoryReplSet | undefined;
}

/**
 * Uses TEST_MONGODB_URI when set (Docker or Atlas). Otherwise starts a real mongod
 * replica set. Test files use separate, randomly named databases.
 */
export default async function globalSetup(): Promise<void> {
  if (process.env.TEST_MONGODB_URI) return;
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  globalThis.__MONGO__ = replSet;
  process.env.TEST_MONGODB_URI = replSet.getUri();
}
