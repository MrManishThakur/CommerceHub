import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { env } from '../src/config/env';
import { startWorker, stopWorker } from '../src/jobs/worker';
import { closeQueue, connectQueue, enqueue } from '../src/queues/queue';

/**
 * Counts the Redis commands of a worker that has nothing to do, to compare with the limits
 * of free Redis plans. Run it against a Redis that nothing else is using.
 */
const MEASURE_SECONDS = 60;
const SPEED_UP = 10; // so these 60 seconds show 10 minutes of normal polling
const MONTH_SECONDS = 30 * 24 * 3600;
const FREE_LIMIT = 500_000; // Upstash free plan, checked December 2026
/** Upstash does not count these. Docker's health check also sends PING. */
const FREE_COMMANDS = ['auth', 'hello', 'select', 'command', 'config', 'info', 'ping', 'quit'];

async function main(): Promise<void> {
  const url = env.REDIS_URL;
  if (!url) throw new Error('Set REDIS_URL to run this measurement');
  await connectDatabase(env.MONGODB_URI);
  const prefix = `measure-${randomUUID()}`;
  const queue = connectQueue({ url, prefix });
  startWorker({ url, prefix, speedUp: SPEED_UP });
  await sleep(4_000); // connect

  // Upstash also bills every command inside a Lua script.
  const names = new Set<string>();
  const count = { sent: 0, insideScripts: 0 };
  const redis = new Redis(url);
  const monitor = await redis.monitor();
  monitor.on('monitor', (_time: string, args: string[], source: string) => {
    const name = args[0]?.toLowerCase() ?? '';
    if (FREE_COMMANDS.includes(name)) return;
    names.add(name);
    if (source === 'lua') count.insideScripts++;
    else count.sent++;
  });
  const take = () => {
    const taken = { ...count };
    count.sent = count.insideScripts = 0;
    return taken;
  };

  try {
    await sleep(MEASURE_SECONDS * 1000);
    const idle = take();
    // This notification does not exist, so only the cost of the job itself is counted.
    await enqueue('send-notification', { id: 'none' }, { jobId: 'measure' });
    await sleep(2_000);
    const job = take();

    const idlePerMonth = Math.round(
      ((idle.sent + idle.insideScripts) * MONTH_SECONDS) / (MEASURE_SECONDS * SPEED_UP),
    );
    const perJob = job.sent + job.insideScripts;
    console.log('Idle:', idle, 'One job:', job);
    console.log('Commands seen:', [...names].join(', '));
    console.log(
      `Idle per month: ${idlePerMonth} (${Math.round((idlePerMonth / FREE_LIMIT) * 100)}% of the free plan)`,
    );
    console.log(`One job: ${perJob}. Room for ${Math.floor((FREE_LIMIT - idlePerMonth) / perJob)} jobs`);
  } finally {
    monitor.disconnect();
    await stopWorker();
    await queue.obliterate({ force: true });
    await closeQueue();
    await redis.quit();
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
    process.exit(); // do not hang on an open connection after an error
  });
