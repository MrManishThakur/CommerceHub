import { logger } from '../config/logger';
import { remindAbandonedCarts } from '../modules/cart/cart.service';
import { addNotification, dispatchNotifications } from '../modules/notifications/outbox';
import { expireOrders } from '../modules/orders/order.service';
import { startStuckRefunds } from '../modules/payments/refund.service';
import { getIndiaHour, getPreviousIndiaDate } from '../utils/india-time';

const MINUTE_MS = 60_000;
const REPORT_HOUR = 6;

/**
 * Finds work in MongoDB at fixed times. A plain timer, not a BullMQ schedule: a waiting
 * schedule makes BullMQ poll Redis every 10 seconds, which free Redis plans cannot afford.
 * Several servers may run this together, because MongoDB lets each piece of work happen once.
 */
const tasks: Record<string, { everyMs: number; run: () => Promise<void> }> = {
  'expire orders': { everyMs: 5 * MINUTE_MS, run: () => expireOrders() },
  'stuck refunds': { everyMs: 5 * MINUTE_MS, run: startStuckRefunds },
  'waiting emails': { everyMs: 5 * MINUTE_MS, run: dispatchNotifications },
  'sales report': { everyMs: 5 * MINUTE_MS, run: () => planSalesReport() },
  'abandoned carts': { everyMs: 60 * MINUTE_MS, run: () => remindAbandonedCarts() },
};

/** Checking "is it past 6?" also works when the server was asleep at exactly 6:00. */
export async function planSalesReport(now = new Date()): Promise<void> {
  if (getIndiaHour(now) < REPORT_HOUR) return;
  const date = getPreviousIndiaDate(now);
  await addNotification({ kind: 'sales-report', refId: date, once: 'daily' });
}

let timers: NodeJS.Timeout[] = [];
const running = new Map<string, Promise<void>>();

function runTask(name: string, run: () => Promise<void>): void {
  if (running.has(name)) return; // the previous run is still busy
  const promise = run()
    .catch((err: unknown) => logger.error({ err, task: name }, 'Scheduled task failed'))
    .finally(() => running.delete(name));
  running.set(name, promise);
}

/** Runs every task now, to catch up after a restart, and then repeats it. */
export function startScheduler(): void {
  for (const [name, { everyMs, run }] of Object.entries(tasks)) {
    runTask(name, run);
    timers.push(setInterval(() => runTask(name, run), everyMs));
  }
}

/** Lets running tasks finish first. */
export async function stopScheduler(): Promise<void> {
  timers.forEach(clearInterval);
  timers = [];
  await Promise.all(running.values());
}
