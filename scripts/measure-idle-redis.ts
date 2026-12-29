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
const IDLE_SECONDS = 65; // one full polling cycle
/** One sweep every 5 minutes, and one cart check every hour, which costs about the same. */
const SCHEDULED_JOBS_PER_MONTH = 30 * 24 * (60 / 5 + 1);
const FREE_LIMIT = 500_000; // Upstash free plan, checked December 2026
/** Upstash does not count these. Docker's health check also sends PING. */
const FREE_COMMANDS = ['auth', 'hello', 'select', 'command', 'config', 'info', 'ping', 'quit'];

async function main(): Promise<void> {
  const url = env.REDIS_URL;
  if (!url) throw new Error('Set REDIS_URL to run this measurement');
  await connectDatabase(env.MONGODB_URI);
  const prefix = `measure-${randomUUID()}`;
  const queue = connectQueue({ url, prefix });
  startWorker(queue, { url, prefix });
  await sleep(4_000); // connect and save schedules
  // A scheduled job during the idle time would be counted as idling, so add one by hand below.
  for (const { key } of await queue.getJobSchedulers()) await queue.removeJobScheduler(key);
  await sleep(1_000);

  // Commands inside a Lua script may or may not be billed, so count them separately.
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
    await sleep(IDLE_SECONDS * 1000);
    const idle = take();
    await enqueue('sweep', {}, { attempts: 1 });
    await sleep(3_000);
    const sweep = take();

    const perMonth = (key: keyof typeof count) =>
      Math.round(idle[key] * ((30 * 24 * 3600) / IDLE_SECONDS) + sweep[key] * SCHEDULED_JOBS_PER_MONTH);
    const sent = perMonth('sent');
    const all = sent + perMonth('insideScripts');
    console.log(`Idle for ${IDLE_SECONDS} s:`, idle, 'One sweep:', sweep);
    console.log('Commands seen:', [...names].join(', '));
    console.log(`Per month, sent by the worker: ${sent} (${Math.round((sent / FREE_LIMIT) * 100)}%)`);
    console.log(`Per month, with script contents: ${all} (${Math.round((all / FREE_LIMIT) * 100)}%)`);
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
