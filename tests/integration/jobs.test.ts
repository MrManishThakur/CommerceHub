import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo } from 'node:net';
import type { Queue } from 'bullmq';
import { Types } from 'mongoose';
import { withTransaction } from '../../src/config/database';
import { sendEmail } from '../../src/config/mailer';
import { planSalesReport, startScheduler, stopScheduler } from '../../src/jobs/scheduler';
import { startWorker, stopWorker } from '../../src/jobs/worker';
import { requestPasswordReset } from '../../src/modules/auth/auth.service';
import { PasswordResetModel } from '../../src/modules/auth/password-reset.model';
import { CartModel } from '../../src/modules/cart/cart.model';
import { remindAbandonedCarts } from '../../src/modules/cart/cart.service';
import { InventoryModel, MovementModel } from '../../src/modules/inventory/inventory.model';
import { adjustStock } from '../../src/modules/inventory/inventory.service';
import { NotificationModel } from '../../src/modules/notifications/notification.model';
import { deliverNotification } from '../../src/modules/notifications/notification.service';
import { addNotification, dispatchNotifications } from '../../src/modules/notifications/outbox';
import { OrderModel } from '../../src/modules/orders/order.model';
import { expireOrders, settlePayment } from '../../src/modules/orders/order.service';
import type { OrderStatus } from '../../src/modules/orders/order.status';
import { PaymentModel } from '../../src/modules/payments/payment.model';
import { startRefund } from '../../src/modules/payments/refund.service';
import { ProductModel } from '../../src/modules/products/product.model';
import { UserModel, type Role } from '../../src/modules/users/user.model';
import { closeQueue, connectQueue, enqueue } from '../../src/queues/queue';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

jest.mock('../../src/config/mailer', () => ({ sendEmail: jest.fn() }));
const sendEmailMock = jest.mocked(sendEmail);

const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';
const ASHA = 'a'.repeat(24);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let queue: Queue;
let prefix: string;
let productId: string;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  sendEmailMock.mockReset().mockResolvedValue(undefined);
  await Promise.all([
    CartModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    MovementModel.deleteMany({}),
    NotificationModel.deleteMany({}),
    OrderModel.deleteMany({}),
    PasswordResetModel.deleteMany({}),
    PaymentModel.deleteMany({}),
    ProductModel.deleteMany({}),
    UserModel.deleteMany({}),
  ]);
  const user = (name: string, role: Role, isActive = true) => ({
    name,
    email: `${name.toLowerCase()}@example.com`,
    passwordHash: 'x',
    role,
    isActive,
  });
  await UserModel.create([
    { ...user('Asha', 'customer'), _id: ASHA },
    user('Meera', 'manager'),
    user('Sam', 'staff'),
    user('Old', 'admin', false),
  ]);
  const mug = { name: 'Mug', slug: 'mug', sku: 'MUG', pricePaise: 10_000, isActive: true };
  productId = (await ProductModel.create(mug)).id;
  await InventoryModel.create({ _id: productId, available: 10, reserved: 2 });

  prefix = `test-${randomUUID()}`;
  queue = connectQueue({ url, prefix, retryDelayMs: 50 });
  await queue.getBackend().client; // connected
});
afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([stopScheduler(), stopWorker()]);
  await queue.obliterate({ force: true }).catch(() => undefined);
  await closeQueue();
});

const start = () => startWorker({ url, prefix });

/** Waits until `check` is true, because the worker runs in the background. */
async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for a job');
}
const notificationStatuses = async () =>
  (await NotificationModel.find().sort({ _id: 1 }).lean()).map(({ status }) => status);

async function addOrder(status: OrderStatus, change: object = {}): Promise<string> {
  const order = await OrderModel.create({
    orderNumber: randomUUID(),
    customerId: ASHA,
    items: [
      {
        productId,
        name: 'Mug',
        sku: 'MUG',
        unitPricePaise: 10_000,
        quantity: 2,
        lineTotalPaise: 20_000,
      },
    ],
    totalPaise: 20_000,
    shippingAddress: {
      fullName: 'Asha',
      phone: '+919876543210',
      line1: '1 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'IN',
    },
    status,
    statusHistory: [{ status, at: new Date() }],
    idempotencyKey: randomUUID(),
    requestHash: 'x',
    ...change,
  });
  return order.id;
}
const confirm = (orderId: string) =>
  withTransaction((session) => settlePayment(orderId, 'confirmed', session));
const stock = async () => {
  const record = await InventoryModel.findById(productId).lean();
  return { available: record?.available, reserved: record?.reserved };
};

describe('order emails', () => {
  it('emails the customer by itself after a payment', async () => {
    start();
    const orderId = await addOrder('pending');
    await confirm(orderId);
    await until(() => sendEmailMock.mock.calls.length === 1);
    expect(sendEmailMock).toHaveBeenCalledWith({
      to: 'asha@example.com',
      subject: expect.stringContaining('is confirmed'),
      text: expect.stringContaining('2 x Mug: ₹200.00'),
      messageId: `<order-status-${orderId}-confirmed@commercehub>`,
    });
    await until(async () => (await notificationStatuses()).join() === 'sent');
  });

  it('promises no email when the transaction is rolled back', async () => {
    const orderId = await addOrder('pending');
    const failed = withTransaction(async (session) => {
      await settlePayment(orderId, 'confirmed', session);
      throw new Error('boom');
    });
    await expect(failed).rejects.toThrow('boom');
    expect(await NotificationModel.countDocuments()).toBe(0);
  });

  it('sends the email later when Redis was down', async () => {
    await closeQueue();
    await confirm(await addOrder('pending'));
    await dispatchNotifications();
    expect(await notificationStatuses()).toEqual(['pending']);

    // The scheduler may send a sales report at the same moment, so look only for this customer.
    await planSalesReport(new Date('2026-03-11T09:00:00Z'));
    const toAsha = () => sendEmailMock.mock.calls.filter(([{ to }]) => to === 'asha@example.com');

    queue = connectQueue({ url, prefix, retryDelayMs: 50 });
    await queue.getBackend().client;
    start();
    startScheduler();
    await until(async () => !(await notificationStatuses()).includes('pending'));
    expect(toAsha()).toHaveLength(1);
  });

  it('skips an email whose customer was deleted', async () => {
    await confirm(await addOrder('pending'));
    await UserModel.deleteOne({ _id: ASHA });
    await deliverNotification((await NotificationModel.findOne().lean())!._id);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(await notificationStatuses()).toEqual(['skipped']);
  });
});

describe('retries and duplicates', () => {
  it('retries a failed email until it is sent', async () => {
    sendEmailMock
      .mockRejectedValueOnce(new Error('mail server down'))
      .mockRejectedValueOnce(new Error('mail server down'));
    start();
    await confirm(await addOrder('pending'));
    await until(async () => (await notificationStatuses()).join() === 'sent');
    expect(sendEmailMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after 5 attempts, and records it', async () => {
    sendEmailMock.mockRejectedValue(new Error('bad address'));
    start();
    await confirm(await addOrder('pending'));
    await until(async () => (await notificationStatuses()).join() === 'failed');
    expect(sendEmailMock).toHaveBeenCalledTimes(5);
    expect(await queue.getFailedCount()).toBe(1);

    await dispatchNotifications(); // must not start over
    expect(await queue.getJobCountByTypes('waiting', 'active', 'delayed')).toBe(0);
  });

  it('sends one email when the same job runs 5 times at once, and again later', async () => {
    await confirm(await addOrder('pending'));
    const id = (await NotificationModel.findOne().lean())!._id;
    await Promise.all(Array.from({ length: 5 }, () => deliverNotification(id)));
    await deliverNotification(id);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it('takes over an email from a worker that crashed', async () => {
    await confirm(await addOrder('pending'));
    const { _id: id } = (await NotificationModel.findOne().lean())!;
    await NotificationModel.updateOne({ _id: id }, { lockedUntil: new Date(Date.now() + MINUTE) });
    await deliverNotification(id);
    expect(sendEmailMock).not.toHaveBeenCalled();
    await NotificationModel.updateOne({ _id: id }, { lockedUntil: new Date(Date.now() - 1) });
    await deliverNotification(id);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

});

it('closes expired orders without any Redis', async () => {
  await closeQueue();
  const orderId = await addOrder('pending', { reservationExpiresAt: new Date(0) });
  startScheduler();
  await until(
    async () => (await OrderModel.findById(orderId).lean())?.status === 'payment_failed',
  );
  expect(await stock()).toEqual({ available: 12, reserved: 0 });
  queue = connectQueue({ url, prefix }); // for the cleanup
});

describe('expired orders', () => {
  const expiredAt = (minutes: number) => ({
    reservationExpiresAt: new Date(Date.now() - minutes * MINUTE),
  });

  it('releases the stock once, even when two servers look at the same moment', async () => {
    const orderId = await addOrder('pending', expiredAt(6));
    await Promise.all([expireOrders(), expireOrders()]);
    await expireOrders();
    expect((await OrderModel.findById(orderId).lean())?.status).toBe('payment_failed');
    expect(await stock()).toEqual({ available: 12, reserved: 0 });
    expect(await MovementModel.countDocuments({ type: 'release' })).toBe(1);
  });

  it('leaves paid orders and orders within the grace time alone', async () => {
    await addOrder('pending', expiredAt(4));
    await addOrder('pending', expiredAt(-10));
    await addOrder('confirmed');
    await expireOrders();
    expect(await OrderModel.countDocuments({ status: 'payment_failed' })).toBe(0);
    expect(await stock()).toEqual({ available: 10, reserved: 2 });
  });

  it('never both expires and confirms an order', async () => {
    const orderId = await addOrder('pending', expiredAt(6));
    await Promise.allSettled([expireOrders(), confirm(orderId)]);
    const status = (await OrderModel.findById(orderId).lean())?.status;
    expect(['confirmed', 'payment_failed']).toContain(status);
    expect(await stock()).toEqual({ available: status === 'confirmed' ? 10 : 12, reserved: 0 });
  });

  it('continues after one order that cannot be expired', async () => {
    const broken = await addOrder('pending', {
      ...expiredAt(60),
      items: [
        {
          productId: new Types.ObjectId(),
          name: 'Gone',
          sku: 'GONE',
          unitPricePaise: 1,
          quantity: 1,
          lineTotalPaise: 1,
        },
      ],
    });
    const good = await addOrder('pending', expiredAt(6));
    await expect(expireOrders()).rejects.toThrow('could not be expired');
    expect((await OrderModel.findById(broken).lean())?.status).toBe('pending');
    expect((await OrderModel.findById(good).lean())?.status).toBe('payment_failed');
  });
});

it('starts working when Redis appears after the API started', async () => {
  await closeQueue();
  // A proxy that is off at first, like a Redis that starts late.
  const target = new URL(url);
  const proxy = createServer((socket) => {
    const upstream = connect(Number(target.port || 6379), target.hostname);
    socket.pipe(upstream).pipe(socket);
    for (const end of [socket, upstream]) end.on('error', () => socket.destroy());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const { port } = proxy.address() as AddressInfo;
  await new Promise((resolve) => proxy.close(resolve));

  queue = connectQueue({ url: `redis://127.0.0.1:${port}`, prefix });
  const job = { orderId: ASHA };
  expect(await enqueue('send-refund', job)).toBe(false);
  proxy.listen(port, '127.0.0.1');
  await queue.getBackend().client;
  expect(await enqueue('send-refund', job)).toBe(true);
  await queue.obliterate({ force: true });
  await closeQueue();
  proxy.close();
}, 15_000);

describe('refunds', () => {
  const addRefund = async () => {
    const orderId = await addOrder('cancelled');
    await PaymentModel.create({
      _id: orderId,
      amountPaise: 20_000,
      currency: 'INR',
      status: 'refund_pending',
      razorpayOrderId: randomUUID(),
      razorpayPaymentId: 'pay_1',
    });
    return orderId;
  };
  const refund = { id: 'rfnd_1', payment_id: 'pay_1', amount: 20_000, status: 'processed' };

  it('retries until Razorpay answers, always with the same key', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('down'))
      .mockImplementation(async () => Response.json(refund));
    start();
    const orderId = await addRefund();
    startRefund(orderId);
    await until(async () => (await PaymentModel.findById(orderId).lean())?.status === 'refunded');
    const keys = fetchMock.mock.calls.map(([, options]) =>
      new Headers(options?.headers).get('x-refund-idempotency'),
    );
    expect(keys).toEqual([`refund-${orderId}-1`, `refund-${orderId}-1`]);
  });

  it('is found by the scheduler when it was never queued', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(refund));
    const orderId = await addRefund();
    start();
    startScheduler();
    await until(async () => (await PaymentModel.findById(orderId).lean())?.status === 'refunded');
  });
});

describe('abandoned carts', () => {
  const setCart = async (hoursAgo: number, items = [{ productId, quantity: 1, seenPricePaise: 1 }]) => {
    const updatedAt = new Date(Date.now() - hoursAgo * HOUR);
    await CartModel.deleteMany({});
    await CartModel.create([{ _id: ASHA, items, updatedAt, createdAt: updatedAt }], {
      timestamps: false,
    });
  };
  const count = () => NotificationModel.countDocuments({ kind: 'cart-reminder' });

  it('reminds once per idle cart, and again only after a new change', async () => {
    await setCart(25);
    await remindAbandonedCarts();
    await remindAbandonedCarts();
    expect(await count()).toBe(1);
    await setCart(30);
    await remindAbandonedCarts();
    expect(await count()).toBe(2);
  });

  it('ignores recent, empty and very old carts', async () => {
    await setCart(23);
    await remindAbandonedCarts();
    await setCart(25, []);
    await remindAbandonedCarts();
    await setCart(100);
    await remindAbandonedCarts();
    expect(await count()).toBe(0);
  });

  it('is not sent when the cart was emptied in the meantime', async () => {
    await setCart(25);
    await remindAbandonedCarts();
    await CartModel.deleteMany({});
    await deliverNotification((await NotificationModel.findOne().lean())!._id);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe('low stock', () => {
  const adjust = (quantity: number) =>
    adjustStock(productId, { quantity, reason: 'correction' }, ASHA);
  const deliver = async () => deliverNotification((await NotificationModel.findOne().lean())!._id);

  it('alerts managers once a day, when stock crosses the level', async () => {
    await adjust(-4); // 6 left, level 5
    expect(await NotificationModel.countDocuments()).toBe(0);
    await adjust(-1);
    await adjust(-1);
    await adjust(+10);
    await adjust(-10);
    expect(await NotificationModel.countDocuments({ kind: 'low-stock' })).toBe(1);

    await deliver();
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['meera@example.com'], // not staff, and not the disabled admin
        text: 'Mug (MUG) has 4 left. The alert level is 5.',
      }),
    );
  });

  it('is skipped after a restock', async () => {
    await adjust(-8);
    await adjust(+20);
    await deliver();
    expect(await notificationStatuses()).toEqual(['skipped']);
  });
});

describe('daily sales report', () => {
  it('counts exactly the orders paid on that day in India', async () => {
    const paidAt = (at: string, status: OrderStatus = 'confirmed') =>
      addOrder(status, { paidAt: new Date(at) });
    await paidAt('2026-03-09T18:29:59.999Z'); // one moment before 10 March in India
    await paidAt('2026-03-09T18:30:00Z');
    await paidAt('2026-03-10T12:00:00Z', 'cancelled'); // paid first, cancelled later
    await paidAt('2026-03-10T18:29:59.999Z');
    await paidAt('2026-03-10T18:30:00Z'); // 11 March
    await addOrder('pending', { createdAt: new Date('2026-03-10T12:00:00Z') });

    await addNotification({ kind: 'sales-report', refId: '2026-03-10', once: 'daily' });
    await deliverNotification('sales-report-2026-03-10-daily');
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Sales report for 10 March 2026',
        text: 'Orders paid: 3\nSales: ₹600.00 (before refunds)\n\nTop products:\n- Mug: 6 sold',
      }),
    );
  });

  it('is planned once a day, from 6:00 in India', async () => {
    await planSalesReport(new Date('2026-03-11T00:29:00Z')); // 5:59
    expect(await NotificationModel.countDocuments()).toBe(0);
    await Promise.all([
      planSalesReport(new Date('2026-03-11T00:30:00Z')),
      planSalesReport(new Date('2026-03-11T09:00:00Z')),
    ]);
    const planned = await NotificationModel.find().lean();
    expect(planned.map(({ refId }) => refId)).toEqual(['2026-03-10']);
  });
});

it('keeps password reset tokens out of Redis and stores only their hash', async () => {
  await requestPasswordReset('asha@example.com');
  const [job] = await queue.getWaiting();
  expect(job?.data).toEqual({ userId: ASHA });
  expect(await PasswordResetModel.countDocuments()).toBe(0); // created only when it is sent

  start();
  await until(() => sendEmailMock.mock.calls.length === 1);
  const token = /token=([\w-]+)/.exec(sendEmailMock.mock.calls[0]![0].text)![1]!;
  expect(JSON.stringify(await PasswordResetModel.find().lean())).not.toContain(token);
});
