import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { withTransaction } from '../../src/config/database';
import { connectRedis, disconnectRedis, tryRedis } from '../../src/config/redis';
import { InventoryModel } from '../../src/modules/inventory/inventory.model';
import { OrderModel } from '../../src/modules/orders/order.model';
import { settlePayment } from '../../src/modules/orders/order.service';
import type { OrderStatus } from '../../src/modules/orders/order.status';
import { PaymentModel } from '../../src/modules/payments/payment.model';
import { saveRefundResult } from '../../src/modules/payments/refund.service';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const MUG = '1'.repeat(24);
const PEN = '2'.repeat(24);
const LAMP = '3'.repeat(24);

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(() =>
  Promise.all([
    InventoryModel.deleteMany({}),
    OrderModel.deleteMany({}),
    PaymentModel.deleteMany({}),
  ]),
);

const get = async (path: string, role: 'admin' | 'manager' | 'staff' = 'manager') => {
  const token = signAccessToken({ id: 'a'.repeat(24), role });
  const res = await request(app)
    .get(`/api/v1/analytics${path}`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return res.body.data;
};

type Line = [productId: string, name: string, unitPricePaise: number, quantity: number];
async function addOrder(paidAt: string | null, lines: Line[], status: OrderStatus = 'confirmed') {
  const items = lines.map(([productId, name, unitPricePaise, quantity]) => ({
    productId,
    name,
    sku: `SKU-${productId[0]}`,
    unitPricePaise,
    quantity,
    lineTotalPaise: unitPricePaise * quantity,
  }));
  const order = await OrderModel.create({
    orderNumber: randomUUID(),
    customerId: 'c'.repeat(24),
    items,
    totalPaise: items.reduce((sum, item) => sum + item.lineTotalPaise, 0),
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
    ...(paidAt && { paidAt: new Date(paidAt) }),
    idempotencyKey: randomUUID(),
    requestHash: 'x',
  });
  return order.id as string;
}
const addPayment = (orderId: string, amountPaise: number, change: object) =>
  PaymentModel.create({
    _id: orderId,
    amountPaise,
    currency: 'INR',
    razorpayOrderId: randomUUID(),
    ...change,
  });

/** Known sales. Not in date order on purpose. */
async function addSales() {
  await addOrder('2026-03-01T06:00:00Z', [[LAMP, 'Lamp', 33_333, 1]]);
  await addOrder('2026-01-31T18:30:00Z', [[MUG, 'Big Mug', 10_000, 2]]); // 1 Feb, 00:00 in India
  await addOrder('2026-01-31T18:29:59.999Z', [[MUG, 'Mug', 10_000, 1]]); // still 31 Jan
  const cancelled = await addOrder('2026-02-10T06:00:00Z', [[PEN, 'Pen', 1_000, 5]], 'cancelled');
  await addPayment(cancelled, 5_000, {
    status: 'refunded',
    refundedAt: new Date('2026-03-05T06:00:00Z'),
  });

  // None of these are sales.
  await addOrder(null, [[LAMP, 'Lamp', 70_000, 9]], 'pending');
  const tooLate = await addOrder(null, [[LAMP, 'Lamp', 90_000, 9]], 'payment_failed');
  await addPayment(tooLate, 810_000, {
    status: 'refunded',
    refundedAt: new Date('2026-02-15T06:00:00Z'),
  });
}

describe('reports match known sales', () => {
  beforeEach(addSales);

  it('summary', async () => {
    expect(await get('/summary?from=2026-01-01&to=2026-03-31')).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
      orders: 4,
      revenuePaise: 68_333,
      averageOrderValuePaise: 17_083, // 17083.25, rounded
      refunds: 1,
      refundedPaise: 5_000,
      netRevenuePaise: 63_333,
      generatedAt: expect.any(String),
    });
  });

  it('a day ends at midnight in India', async () => {
    expect(await get('/summary?from=2026-01-31&to=2026-01-31')).toMatchObject({
      orders: 1,
      revenuePaise: 10_000,
    });
    expect(await get('/summary?from=2026-02-01&to=2026-02-01')).toMatchObject({
      orders: 1,
      revenuePaise: 20_000,
    });
  });

  it('monthly sales, including a month without any', async () => {
    const { months } = await get('/monthly-sales?from=2025-12&to=2026-03');
    const month = (name: string, orders: number, revenuePaise: number, refundedPaise = 0) => ({
      month: name,
      orders,
      revenuePaise,
      refundedPaise,
      netRevenuePaise: revenuePaise - refundedPaise,
    });
    expect(months).toEqual([
      month('2025-12', 0, 0),
      month('2026-01', 1, 10_000),
      month('2026-02', 2, 25_000),
      month('2026-03', 1, 33_333, 5_000),
    ]);
  });

  it('top products, with the latest name', async () => {
    const { products } = await get('/top-products?from=2026-01-01&to=2026-03-31');
    expect(products).toEqual([
      { productId: PEN, name: 'Pen', sku: 'SKU-2', quantity: 5, revenuePaise: 5_000 },
      { productId: MUG, name: 'Big Mug', sku: 'SKU-1', quantity: 3, revenuePaise: 30_000 },
      { productId: LAMP, name: 'Lamp', sku: 'SKU-3', quantity: 1, revenuePaise: 33_333 },
    ]);
    const limited = await get('/top-products?from=2026-01-01&to=2026-03-31&limit=1');
    expect(limited.products).toHaveLength(1);
  });

  it('is empty, not an error, without sales', async () => {
    expect(await get('/summary?from=2020-01-01&to=2020-01-31')).toMatchObject({
      orders: 0,
      revenuePaise: 0,
      averageOrderValuePaise: 0,
      netRevenuePaise: 0,
    });
    expect((await get('/top-products?from=2020-01-01&to=2020-01-31')).products).toEqual([]);
  });

  it('shows staff no money', async () => {
    const range = 'from=2026-01-01&to=2026-03-31';
    const reports = [
      await get(`/summary?${range}`, 'staff'),
      await get('/monthly-sales?from=2026-01&to=2026-03', 'staff'),
      await get(`/top-products?${range}`, 'staff'),
    ];
    expect(reports[0].orders).toBe(4);
    expect(reports[1].months[1]).toEqual({ month: '2026-02', orders: 2 });
    expect(reports[2].products[0].quantity).toBe(5);
    expect(JSON.stringify(reports)).not.toMatch(/paise|refund/i);
  });

  it('finds paid orders and refunds with an index', async () => {
    const range = { $gte: new Date('2026-01-01'), $lt: new Date('2026-02-01') };
    const [orders, refunds] = await Promise.all([
      OrderModel.find({ paidAt: range }).explain('queryPlanner'),
      PaymentModel.find({ refundedAt: range }).explain('queryPlanner'),
    ]);
    expect(JSON.stringify(orders)).toContain('"indexName":"paidAt_1"');
    expect(JSON.stringify(refunds)).toContain('"indexName":"refundedAt_1"');
  });
});

it('counts a real payment, and its later refund once', async () => {
  await InventoryModel.create({ _id: MUG, available: 0, reserved: 1 });
  const orderId = await addOrder(null, [[MUG, 'Mug', 10_000, 1]], 'pending');
  await addPayment(orderId, 10_000, { status: 'refund_pending' });
  expect(await get('/summary')).toMatchObject({ orders: 0 });

  await withTransaction((session) => settlePayment(orderId, 'confirmed', session));
  expect(await get('/summary')).toMatchObject({ orders: 1, revenuePaise: 10_000, refunds: 0 });

  const refund = { id: 'rfnd_1', status: 'processed' } as const;
  for (let i = 0; i < 2; i++) {
    await withTransaction((session) => saveRefundResult(orderId, refund, session));
  }
  expect(await get('/summary')).toMatchObject({
    orders: 1,
    revenuePaise: 10_000,
    refunds: 1,
    netRevenuePaise: 0,
  });
});

describe('with Redis', () => {
  const prefix = `test-${randomUUID()}:`;
  beforeAll(() => connectRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379', prefix));
  afterAll(async () => {
    await tryRedis(async (redis) => {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length) await redis.del(keys.map((key) => key.slice(prefix.length)));
    });
    await disconnectRedis();
  });

  it('caches a report for 5 minutes, and still hides money from staff', async () => {
    await addSales();
    const path = '/summary?from=2026-01-01&to=2026-03-31';
    const first = await get(path);
    await OrderModel.deleteMany({});
    expect(await get(path)).toEqual(first);
    expect(Object.keys(await get(path, 'staff'))).toEqual(['from', 'to', 'orders', 'generatedAt']);

    const ttl = await tryRedis((redis) => redis.ttl('analytics:summary:2026-01-01:2026-03-31'));
    expect(ttl).toBeGreaterThan(280);
    expect(ttl).toBeLessThanOrEqual(300);
  });
});
