import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { sendEmail } from '../../src/config/mailer';
import { ActivityModel } from '../../src/modules/activity-logs/activity.model';
import { requestPasswordReset } from '../../src/modules/auth/auth.service';
import { CategoryModel } from '../../src/modules/categories/category.model';
import { InventoryModel, MovementModel } from '../../src/modules/inventory/inventory.model';
import { OrderModel } from '../../src/modules/orders/order.model';
import { PaymentModel } from '../../src/modules/payments/payment.model';
import { ProductModel } from '../../src/modules/products/product.model';
import { UserModel, type Role } from '../../src/modules/users/user.model';
import { createUser } from '../../src/modules/users/user.service';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

jest.mock('../../src/config/mailer', () => ({ sendEmail: jest.fn() }));

const PASSWORD = 'correct-horse-battery';
let app: ReturnType<typeof createApp>;
let adminId: string;
let managerId: string;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
afterEach(() => jest.restoreAllMocks());
beforeEach(async () => {
  app = createApp(); // new rate-limit counters
  await Promise.all([
    CategoryModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    MovementModel.deleteMany({}),
    OrderModel.deleteMany({}),
    PaymentModel.deleteMany({}),
    ProductModel.deleteMany({}),
    UserModel.deleteMany({}),
  ]);
  adminId = await addUser('admin');
  managerId = await addUser('manager');
  await ActivityModel.deleteMany({});
});

const addUser = async (role: Role) =>
  (await createUser({ name: role, email: `${role}@example.com`, password: PASSWORD }, role)).id;

type Method = 'get' | 'post' | 'patch' | 'delete';
const send = (method: Method, path: string, body?: object, id = managerId, role: Role = 'manager') =>
  request(app)
    [method](`/api/v1${path}`)
    .set('Authorization', `Bearer ${signAccessToken({ id, role })}`)
    .send(body);
const asAdmin = (method: Method, path: string, body?: object) =>
  send(method, path, body, adminId, 'admin');
const login = (email: string, password: string) =>
  request(app).post('/api/v1/auth/login').send({ email, password });

/** Everything recorded so far, oldest first. */
const recorded = async () =>
  (await ActivityModel.find().sort({ _id: 1 }).lean()).map(({ action, actorId, targetId, details }) => ({
    action,
    actorId: actorId?.toString() ?? null,
    targetId: targetId?.toString() ?? null,
    details,
  }));
const actions = async () => (await recorded()).map(({ action }) => action);

async function addProduct() {
  const category = await CategoryModel.create({ name: 'Kitchen', slug: 'kitchen' });
  const body = { name: 'Mug', sku: 'MUG', pricePaise: 100, categoryId: category.id };
  const res = await send('post', '/products', body).expect(201);
  return { id: res.body.data.product.id as string, body };
}

describe('logins', () => {
  it('records successes and failures, with the IP address', async () => {
    await login('manager@example.com', PASSWORD).expect(200);
    await login('manager@example.com', 'wrong-password').expect(401);
    await login('nobody@example.com', 'wrong-password').expect(401);
    const user = { targetId: managerId, details: null };
    expect(await recorded()).toEqual([
      { action: 'user.login', actorId: managerId, ...user },
      { action: 'user.login_failed', actorId: null, ...user },
      { action: 'user.login_failed', actorId: null, targetId: null, details: null },
    ]);
    expect(await ActivityModel.countDocuments({ ip: /127\.0\.0\.1$/ })).toBe(3);
  });

  it('never stores passwords, tokens or email addresses', async () => {
    const register = { name: 'Asha', email: 'asha@example.com', password: PASSWORD };
    const registered = await request(app).post('/api/v1/auth/register').send(register).expect(201);
    const cookie = String(registered.headers['set-cookie']).split(';')[0]!;
    const refresh = () => request(app).post('/api/v1/auth/refresh').set('Cookie', cookie);
    await refresh().expect(200);
    await refresh().expect(401); // the same token again
    await requestPasswordReset('asha@example.com');
    const { text } = jest.mocked(sendEmail).mock.lastCall![0];
    const token = /token=([\w-]+)/.exec(text)![1]!;
    const password = 'a-new-password-123';
    await request(app).post('/api/v1/auth/reset-password').send({ token, password }).expect(200);
    await login('asha@example.com', password).expect(200);

    expect(await actions()).toEqual([
      'user.created',
      'user.token_reused',
      'user.password_reset',
      'user.login',
    ]);
    const everything = JSON.stringify(await ActivityModel.find().lean());
    const secret = decodeURIComponent(cookie).split('.')[1]!;
    for (const value of [PASSWORD, password, token, secret, 'asha@example.com']) {
      expect(everything).not.toContain(value);
    }
  });

  it('still lets people in when the log cannot be written', async () => {
    jest.spyOn(ActivityModel, 'create').mockRejectedValue(new Error('disk full'));
    await login('manager@example.com', PASSWORD).expect(200);
    await login('manager@example.com', 'wrong-password').expect(401);
  });
});

describe('products and stock', () => {
  it('records who changed what, and only real changes', async () => {
    const { id } = await addProduct();
    await send('patch', `/products/${id}`, { pricePaise: 200, description: 'Blue' }).expect(200);
    await send('patch', `/products/${id}`, { pricePaise: 200 }).expect(200); // no change
    await send('patch', `/products/${id}/status`, { isActive: true }).expect(200);
    await send('patch', `/products/${id}/status`, { isActive: false }).expect(200);
    await send('post', `/inventory/${id}/adjustments`, { quantity: 5, reason: 'received' }).expect(201);
    await send('patch', `/inventory/${id}`, { lowStockThreshold: 9 }).expect(200);
    await send('delete', `/products/${id}`).expect(200);

    const by = { actorId: managerId, targetId: id };
    expect(await recorded()).toEqual([
      { action: 'product.created', ...by, details: { name: 'Mug', sku: 'MUG', pricePaise: 100 } },
      {
        action: 'product.updated',
        ...by,
        details: { pricePaise: { from: 100, to: 200 }, description: 'changed' },
      },
      { action: 'product.updated', ...by, details: { isActive: { from: false, to: true } } },
      { action: 'product.updated', ...by, details: { isActive: { from: true, to: false } } },
      { action: 'stock.adjusted', ...by, details: { quantity: 5, reason: 'received', available: 5 } },
      { action: 'stock.threshold_changed', ...by, details: { from: 5, to: 9 } },
      { action: 'product.deleted', ...by, details: { name: 'Mug', sku: 'MUG' } },
    ]);
  });

  it('records nothing when the change fails', async () => {
    const { id, body } = await addProduct();
    await ActivityModel.deleteMany({});
    await send('post', '/products', { ...body, slug: 'other' }).expect(409); // duplicate SKU
    await send('post', `/inventory/${id}/adjustments`, { quantity: -1, reason: 'lost' }).expect(409);
    await send('patch', `/products/${'f'.repeat(24)}`, { pricePaise: 1 }).expect(404);
    expect(await actions()).toEqual([]);
  });

  it('undoes the change when it cannot be recorded', async () => {
    const { id } = await addProduct();
    jest.spyOn(ActivityModel, 'create').mockRejectedValue(new Error('disk full'));
    await send('post', `/inventory/${id}/adjustments`, { quantity: 5, reason: 'received' }).expect(500);
    expect((await InventoryModel.findById(id).lean())?.available).toBe(0);
    expect(await MovementModel.countDocuments()).toBe(0);
  });
});

it('records a payment once, however often Razorpay reports it', async () => {
  const productId = 'b'.repeat(24);
  await InventoryModel.create({ _id: productId, available: 0, reserved: 1 });
  const order = await OrderModel.create({
    orderNumber: 'CH-1',
    customerId: 'c'.repeat(24),
    items: [
      { productId, name: 'Mug', sku: 'MUG', unitPricePaise: 100, quantity: 1, lineTotalPaise: 100 },
    ],
    totalPaise: 100,
    shippingAddress: {
      fullName: 'Asha',
      phone: '+919876543210',
      line1: '1 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'IN',
    },
    statusHistory: [{ status: 'pending', at: new Date() }],
    idempotencyKey: randomUUID(),
    requestHash: 'x',
  });
  await PaymentModel.create({
    _id: order.id,
    amountPaise: 100,
    currency: 'INR',
    razorpayOrderId: 'order_1',
  });
  const webhook = async (event: string, status: string) => {
    const entity = { id: 'pay_1', order_id: 'order_1', amount: 100, currency: 'INR', status };
    const body = JSON.stringify({ event, payload: { payment: { entity } } });
    await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Event-Id', randomUUID())
      .set('X-Razorpay-Signature', createHmac('sha256', 'test-webhook-secret').update(body).digest('hex'))
      .send(body)
      .expect(200);
  };
  await webhook('payment.failed', 'failed');
  await webhook('payment.captured', 'captured');
  await webhook('payment.captured', 'captured');
  await webhook('payment.failed', 'failed'); // late, so ignored

  const system = { actorId: null, targetId: order.id };
  expect(await recorded()).toEqual([
    { action: 'payment.failed', ...system, details: { reason: 'Payment failed' } },
    {
      action: 'payment.captured',
      ...system,
      details: { razorpayPaymentId: 'pay_1', amountPaise: 100 },
    },
    {
      action: 'order.status_changed',
      ...system,
      details: { orderNumber: 'CH-1', from: 'pending', to: 'confirmed' },
    },
  ]);
});

describe('accounts', () => {
  it('records account changes, and forgets the IP address of a deleted customer', async () => {
    const asha = await addUser('customer');
    await login('customer@example.com', PASSWORD).expect(200);
    await send('patch', `/customers/${asha}`, { name: 'Asha Rao' }).expect(200);
    await asAdmin('patch', `/users/${managerId}`, { role: 'staff' }).expect(200);
    await asAdmin('delete', `/customers/${asha}`).expect(200);

    expect(await recorded()).toEqual([
      { action: 'user.created', actorId: asha, targetId: asha, details: { role: 'customer' } },
      { action: 'user.login', actorId: asha, targetId: asha, details: null },
      { action: 'customer.updated', actorId: managerId, targetId: asha, details: { name: 'changed' } },
      {
        action: 'user.updated',
        actorId: adminId,
        targetId: managerId,
        details: { role: { from: 'manager', to: 'staff' } },
      },
      { action: 'customer.deleted', actorId: adminId, targetId: asha, details: null },
    ]);
    expect(await ActivityModel.countDocuments({ ip: { $exists: true } })).toBe(0);
  });
});

describe('GET /activity-logs', () => {
  const list = async (query: string) => (await asAdmin('get', `/activity-logs?${query}`).expect(200)).body;

  it('filters and pages, newest first', async () => {
    const at = (createdAt: string, change: object) =>
      ActivityModel.create({ action: 'user.login', createdAt: new Date(createdAt), ...change });
    const now = Date.now();
    const day = (ago: number) => new Date(now + 5.5 * 3_600_000 - ago * 86_400_000).toISOString().slice(0, 10);
    // The last moment of the day before yesterday in India, and the first of yesterday.
    const midnight = Date.parse(`${day(1)}T00:00:00+05:30`);
    await at(new Date(midnight - 1).toISOString(), { targetId: managerId });
    await at(new Date(midnight).toISOString(), { targetId: managerId, actorId: managerId });
    await at(new Date(now).toISOString(), { action: 'stock.adjusted', actorId: adminId });

    const all = await list('limit=2');
    expect(all.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 });
    expect(all.data.activities[0]).toMatchObject({
      action: 'stock.adjusted',
      actorId: adminId,
      targetId: null,
      details: null,
      ip: null,
    });
    expect((await list('limit=2&page=2')).data.activities).toHaveLength(1);
    expect((await list('action=stock.adjusted')).meta.total).toBe(1);
    expect((await list(`targetId=${managerId}`)).meta.total).toBe(2);
    expect((await list(`actorId=${managerId}`)).meta.total).toBe(1);
    expect((await list(`from=${day(1)}&to=${day(1)}`)).meta.total).toBe(1);
    expect((await list(`to=${day(2)}`)).meta.total).toBe(1);
  });
});
