import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, getRedisStatus } from '../src/config/redis';
import { insertSampleProducts, SAMPLE_COUNT, sampleCategoryIds } from './sample-products';

/**
 * Measures real HTTP requests to the API, with and without Redis, on 20,000 products.
 * Uses its own temporary database and key prefix, and drops the database afterwards.
 */
const REQUESTS = 600;
const CONCURRENCY = 10;
const ROUNDS = 3;

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

interface Result {
  p50: number;
  p95: number;
  perSecond: number;
}

async function run(url: string): Promise<Result> {
  const times: number[] = [];
  let next = 0;
  const worker = async () => {
    while (next++ < REQUESTS) {
      const start = performance.now();
      const response = await fetch(url);
      await response.arrayBuffer();
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      times.push(performance.now() - start);
    }
  };
  const start = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const seconds = (performance.now() - start) / 1000;
  times.sort((a, b) => a - b);
  return {
    p50: times[Math.floor(times.length * 0.5)]!,
    p95: times[Math.floor(times.length * 0.95)]!,
    perSecond: REQUESTS / seconds,
  };
}

async function main(): Promise<void> {
  const redisUrl = env.REDIS_URL;
  if (!redisUrl) throw new Error('Set REDIS_URL to run this benchmark');
  await mongoose.connect(env.MONGODB_URI, {
    dbName: `benchmark-${randomUUID()}`,
    serverSelectionTimeoutMS: 5_000,
  });
  const prefix = `benchmark-${randomUUID()}:`;
  const server = createApp().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await insertSampleProducts();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/products`;
    const { data } = (await (await fetch(base)).json()) as { data: { products: { id: string }[] } };
    const urls = {
      'all products': base,
      'one category': `${base}?categoryId=${sampleCategoryIds[0]}`,
      'one product': `${base}/${data.products[0]!.id}`,
    };

    const rows = [];
    for (const [name, url] of Object.entries(urls)) {
      const without: Result[] = [];
      const withRedis: Result[] = [];
      // Alternate, so that a slow moment on this machine affects both sides.
      for (let round = 0; round < ROUNDS; round++) {
        const expected = await (await fetch(url)).text(); // also warms up MongoDB
        without.push(await run(url));

        await connectRedis(redisUrl, prefix);
        assert.equal(await getRedisStatus(), 'up');
        await fetch(url).then((response) => response.text()); // fills the cache
        assert.equal(await (await fetch(url)).text(), expected);
        withRedis.push(await run(url));
        await disconnectRedis();
      }
      const pick = (runs: Result[], key: keyof Result) =>
        Number(median(runs.map((r) => r[key])).toFixed(1));
      rows.push({
        request: name,
        'p50 ms (MongoDB)': pick(without, 'p50'),
        'p50 ms (Redis)': pick(withRedis, 'p50'),
        'p95 ms (MongoDB)': pick(without, 'p95'),
        'p95 ms (Redis)': pick(withRedis, 'p95'),
        'req/s (MongoDB)': pick(without, 'perSecond'),
        'req/s (Redis)': pick(withRedis, 'perSecond'),
      });
    }
    console.log(
      `${SAMPLE_COUNT} products, ${CONCURRENCY} requests at a time, median of ${ROUNDS} runs`,
    );
    console.table(rows);
  } finally {
    server.close();
    server.closeAllConnections();
    await disconnectRedis();
    await mongoose.connection.dropDatabase();
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
