import { sendPasswordReset } from '../modules/auth/auth.service';
import { deliverNotification } from '../modules/notifications/notification.service';
import { sendRefund } from '../modules/payments/refund.service';
import type { JobName, Jobs } from '../queues/queue';

/**
 * Everything here may run twice: a worker can crash after doing the work and before saying
 * so. Each function checks MongoDB first, or uses the provider's idempotency key.
 */
const handlers: { [N in JobName]: (data: Jobs[N]) => Promise<void> } = {
  'send-notification': ({ id }) => deliverNotification(id),
  'send-password-reset': ({ userId }) => sendPasswordReset(userId),
  'send-refund': ({ orderId }) => sendRefund(orderId),
};

export async function processJob(name: string, data: unknown): Promise<void> {
  if (!Object.hasOwn(handlers, name)) throw new Error(`Unknown job: ${name}`);
  await (handlers[name as JobName] as (data: unknown) => Promise<void>)(data);
}
