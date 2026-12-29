import { sendPasswordReset } from '../modules/auth/auth.service';
import { remindAbandonedCarts } from '../modules/cart/cart.service';
import { deliverNotification } from '../modules/notifications/notification.service';
import { addNotification, dispatchNotifications } from '../modules/notifications/outbox';
import { expireOrders } from '../modules/orders/order.service';
import { queueStuckRefunds, sendRefund } from '../modules/payments/refund.service';
import type { JobName, Jobs } from '../queues/queue';
import { getPreviousIndiaDate } from '../utils/india-time';

/**
 * Everything here may run twice: a worker can crash after doing the work and before saying
 * so. Each function checks MongoDB first, so the second run changes nothing.
 */
const handlers: { [N in JobName]: (data: Jobs[N]) => Promise<void> } = {
  'send-notification': ({ id }) => deliverNotification(id),
  'send-password-reset': ({ userId }) => sendPasswordReset(userId),
  'send-refund': ({ orderId }) => sendRefund(orderId),
  sweep: runSweep,
  'cart-reminders': () => remindAbandonedCarts(),
  'sales-report': async () => {
    const date = getPreviousIndiaDate();
    await addNotification({ kind: 'sales-report', refId: date, once: 'daily' });
  },
};

/** Redis only speeds things up. This finds whatever it lost, using MongoDB alone. */
async function runSweep(): Promise<void> {
  const results = await Promise.allSettled([
    expireOrders(),
    queueStuckRefunds(),
    dispatchNotifications(),
  ]);
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
  if (errors.length > 0) throw new AggregateError(errors, 'Part of the sweep failed');
}

export async function processJob(name: string, data: unknown): Promise<void> {
  if (!Object.hasOwn(handlers, name)) throw new Error(`Unknown job: ${name}`);
  await (handlers[name as JobName] as (data: unknown) => Promise<void>)(data);
}
