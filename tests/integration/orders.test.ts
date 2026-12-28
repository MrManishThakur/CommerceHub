import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { withTransaction } from '../../src/config/database';
import { CartModel } from '../../src/modules/cart/cart.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { InventoryModel, MovementModel } from '../../src/modules/inventory/inventory.model';
import { OrderModel } from '../../src/modules/orders/order.model';
import { settlePayment } from '../../src/modules/orders/order.service';
import { ProductModel } from '../../src/modules/products/product.model';
import { UserModel, type Role } from '../../src/modules/users/user.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const ASHA = 'a'.repeat(24);
const RAVI = 'b'.repeat(24);
const STAFF = 'c'.repeat(24);
const ADDRESS_ID = 'd'.repeat(24);
const address = {
  fullName: 'Asha Rao',
  phone: '+919876543210',
  line1: '1 MG Road',
  line2: '',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  country: 'IN',
};

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
afterEach(() => jest.restoreAllMocks());
beforeEach(async () => {
  await Promise.all([
    CartModel.deleteMany({}),
    CustomerModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    MovementModel.deleteMany({}),
    OrderModel.deleteMany({}),
    ProductModel.deleteMany({}),
    UserModel.deleteMany({}),
  ]);
  await CustomerModel.create(
    [ASHA, RAVI].map((_id) => ({ _id, addresses: [{ ...address, _id: ADDRESS_ID }] })),
  );
});

type Method = 'get' | 'post' | 'patch' | 'delete';
function send(method: Method, path: string, body?: object, id = ASHA, role: Role = 'customer') {
  return request(app)
    [method](`/api/v1${path}`)
    .set('Authorization', `Bearer ${signAccessToken({ id, role })}`)
    .send(body);
}
const asStaff = (method: Method, path: string, body?: object, role: Role = 'staff') =>
  send(method, path, body, STAFF, role);

async function addProduct(name: string, stock: number, pricePaise = 10_000): Promise<string> {
  const product = await ProductModel.create({
    name,
    slug: name.toLowerCase(),
    sku: name.toUpperCase(),
    pricePaise,
    isActive: true,
  });
  await InventoryModel.create({ _id: product._id, available: stock });
  return product.id;
}

async function fillCart(items: Record<string, number>, id = ASHA) {
  for (const [productId, quantity] of Object.entries(items)) {
    await send('post', '/cart/items', { productId, quantity }, id).expect(200);
  }
}

const checkout = (expectedTotalPaise: number, key: string = randomUUID(), id = ASHA) =>
  send('post', '/orders', { addressId: ADDRESS_ID, expectedTotalPaise }, id).set(
    'Idempotency-Key',
    key,
  );

async function placeOrder(items: Record<string, number>, total: number, id = ASHA) {
  await fillCart(items, id);
  return (await checkout(total, undefined, id).expect(201)).body.data.order;
}

const settle = (id: string, result: 'confirmed' | 'payment_failed') =>
  withTransaction((session) => settlePayment(id, result, session));

async function stockOf(id: string) {
  const record = await InventoryModel.findById(id).lean();
  return { available: record?.available, reserved: record?.reserved };
}
const cartSize = async (id = ASHA) =>
  (await send('get', '/cart', undefined, id).expect(200)).body.data.cart.items.length;
const statuses = (results: { status: number }[]) => results.map((r) => r.status).sort();

describe('checkout', () => {
  it('creates the order, reserves stock and empties the cart', async () => {
    const mug = await addProduct('Mug', 5, 20_000);
    const lamp = await addProduct('Lamp', 5, 50_000);
    const order = await placeOrder({ [mug]: 2, [lamp]: 1 }, 90_000);

    expect(order).toMatchObject({
      orderNumber: expect.stringMatching(/^CH-[0-9A-Z]{10}$/),
      status: 'pending',
      totalPaise: 90_000,
      items: [
        { productId: mug, name: 'Mug', sku: 'MUG', quantity: 2, lineTotalPaise: 40_000 },
        { productId: lamp, quantity: 1, lineTotalPaise: 50_000 },
      ],
      shippingAddress: address,
      statusHistory: [{ status: 'pending' }],
    });
    expect(await stockOf(mug)).toEqual({ available: 3, reserved: 2 });
    expect(await cartSize()).toBe(0);
    const movement = await MovementModel.findOne({ productId: mug }).lean();
    expect(movement).toMatchObject({ type: 'reservation' });
    expect(movement?.orderId?.toString()).toBe(order.id);
  });

  it('never changes an old order when the product or address changes', async () => {
    const mug = await addProduct('Mug', 5, 20_000);
    const { id } = await placeOrder({ [mug]: 1 }, 20_000);
    await ProductModel.updateOne({ _id: mug }, { name: 'Cup', sku: 'CUP', pricePaise: 1 });
    await CustomerModel.updateOne({ _id: ASHA }, { addresses: [] });

    const res = await send('get', `/orders/${id}`).expect(200);
    expect(res.body.data.order).toMatchObject({
      items: [{ name: 'Mug', sku: 'MUG', unitPricePaise: 20_000 }],
      shippingAddress: address,
    });
  });

  it('stops when the total is not what the customer saw', async () => {
    const mug = await addProduct('Mug', 5, 20_000);
    await fillCart({ [mug]: 1 });
    await ProductModel.updateOne({ _id: mug }, { pricePaise: 25_000 });

    const res = await checkout(20_000).expect(409);
    expect(res.body.errors[0].message).toBe('The total is now 25000');
    expect(await cartSize()).toBe(1);
    await checkout(25_000).expect(201);
  });

  it('rejects an empty cart, unavailable items and an unknown address', async () => {
    await checkout(100).expect(409);

    const mug = await addProduct('Mug', 5);
    await fillCart({ [mug]: 2 });
    await send('post', '/orders', { addressId: STAFF, expectedTotalPaise: 20_000 })
      .set('Idempotency-Key', randomUUID())
      .expect(400);

    await InventoryModel.updateOne({ _id: mug }, { available: 1 });
    const res = await checkout(20_000).expect(409);
    expect(res.body.errors).toEqual([{ path: mug, message: 'insufficient_stock' }]);
    expect(await OrderModel.countDocuments()).toBe(0);
  });

  it('rolls everything back when saving the order fails', async () => {
    const mug = await addProduct('Mug', 5);
    const lamp = await addProduct('Lamp', 5);
    await fillCart({ [mug]: 1, [lamp]: 1 });
    const key = randomUUID();

    // Fails after the stock of both products was reserved.
    jest.spyOn(OrderModel, 'create').mockRejectedValueOnce(new Error('disk full'));
    await checkout(20_000, key).expect(500);
    expect(await stockOf(mug)).toEqual({ available: 5, reserved: 0 });
    expect(await stockOf(lamp)).toEqual({ available: 5, reserved: 0 });
    expect(await MovementModel.countDocuments()).toBe(0);
    expect(await cartSize()).toBe(2);

    await checkout(20_000, key).expect(201); // the same key can be retried
  });
});

describe('duplicate and simultaneous checkouts', () => {
  it('creates one order when the same request arrives 6 times at once', async () => {
    const mug = await addProduct('Mug', 10);
    await fillCart({ [mug]: 2 });
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, () => checkout(20_000, key)));

    expect(statuses(results)).toEqual([200, 200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.data.order.id)).size).toBe(1);
    expect(await OrderModel.countDocuments()).toBe(1);
    expect(await stockOf(mug)).toEqual({ available: 8, reserved: 2 });
  });

  it('returns the first order on a later retry, even with a new cart', async () => {
    const mug = await addProduct('Mug', 10);
    await fillCart({ [mug]: 1 });
    const key = randomUUID();
    const first = await checkout(10_000, key).expect(201);
    await fillCart({ [mug]: 3 });
    const retry = await checkout(10_000, key).expect(200);
    expect(retry.body.data.order.id).toBe(first.body.data.order.id);
    expect(await cartSize()).toBe(1);
  });

  it('rejects a key reused for a different request, but not by another customer', async () => {
    const mug = await addProduct('Mug', 10);
    await fillCart({ [mug]: 1 });
    await fillCart({ [mug]: 1 }, RAVI);
    const key = randomUUID();
    await checkout(10_000, key).expect(201);
    await checkout(99_000, key).expect(422);
    await checkout(10_000, key, RAVI).expect(201);
  });

  it('orders one cart only once from two tabs with different keys', async () => {
    const mug = await addProduct('Mug', 10);
    await fillCart({ [mug]: 1 });
    expect(statuses(await Promise.all([checkout(10_000), checkout(10_000)]))).toEqual([201, 409]);
    expect(await stockOf(mug)).toEqual({ available: 9, reserved: 1 });
  });

  it('sells the last item to only one of two customers', async () => {
    const mug = await addProduct('Mug', 1);
    await fillCart({ [mug]: 1 });
    await fillCart({ [mug]: 1 }, RAVI);
    const results = await Promise.all([checkout(10_000), checkout(10_000, undefined, RAVI)]);
    expect(statuses(results)).toEqual([201, 409]);
    expect(await stockOf(mug)).toEqual({ available: 0, reserved: 1 });
    expect((await cartSize()) + (await cartSize(RAVI))).toBe(1); // the loser keeps their cart
  });
});

describe('order status', () => {
  it('follows the lifecycle and sells the stock once', async () => {
    const mug = await addProduct('Mug', 5);
    const { id } = await placeOrder({ [mug]: 2 }, 20_000);
    const setStatus = (status: string) => asStaff('patch', `/orders/${id}/status`, { status });

    await setStatus('processing').expect(409); // not paid yet
    await settle(id, 'confirmed');
    expect(await stockOf(mug)).toEqual({ available: 3, reserved: 0 });
    await expect(settle(id, 'confirmed')).rejects.toThrow('cannot become confirmed');

    await setStatus('shipped').expect(409); // cannot skip a step
    await setStatus('processing').expect(200);
    await setStatus('shipped').expect(200);
    const res = await setStatus('delivered').expect(200);
    await setStatus('processing').expect(409); // cannot go back

    const { statusHistory, reservationExpiresAt } = res.body.data.order;
    expect(reservationExpiresAt).toBeNull();
    expect(statusHistory.map((h: { status: string }) => h.status)).toEqual([
      'pending',
      'confirmed',
      'processing',
      'shipped',
      'delivered',
    ]);
    expect(statusHistory[1].actorId).toBeNull();
    expect(statusHistory[2].actorId).toBe(STAFF);
    expect(await stockOf(mug)).toEqual({ available: 3, reserved: 0 });
  });

  it('releases stock when payment fails', async () => {
    const mug = await addProduct('Mug', 5);
    const { id } = await placeOrder({ [mug]: 2 }, 20_000);
    await settle(id, 'payment_failed');
    expect(await stockOf(mug)).toEqual({ available: 5, reserved: 0 });
    await expect(settle(id, 'confirmed')).rejects.toThrow('cannot become confirmed');
  });
});

describe('cancellation', () => {
  const cancel = (id: string, customer = ASHA) =>
    send('post', `/orders/${id}/cancel`, { reason: 'Changed my mind' }, customer);

  it('releases the stock of an unpaid order exactly once', async () => {
    const mug = await addProduct('Mug', 5);
    const { id } = await placeOrder({ [mug]: 2 }, 20_000);
    const results = await Promise.all(Array.from({ length: 5 }, () => cancel(id)));
    expect(statuses(results)).toEqual([200, 409, 409, 409, 409]);
    expect(await stockOf(mug)).toEqual({ available: 5, reserved: 0 });
  });

  it('returns the stock of a paid order', async () => {
    const mug = await addProduct('Mug', 5);
    const { id } = await placeOrder({ [mug]: 2 }, 20_000);
    await settle(id, 'confirmed');
    await cancel(id).expect(200);
    expect(await stockOf(mug)).toEqual({ available: 5, reserved: 0 });
    expect(await MovementModel.countDocuments({ type: 'return' })).toBe(1);
  });

  it('works for a paid order whose product was deleted', async () => {
    const mug = await addProduct('Mug', 5);
    const { id } = await placeOrder({ [mug]: 2 }, 20_000);
    await settle(id, 'confirmed');
    await asStaff('patch', `/products/${mug}/status`, { isActive: false }, 'manager').expect(200);
    await asStaff('delete', `/products/${mug}`, undefined, 'manager').expect(200);
    await cancel(id).expect(200);
  });

  it('is limited to managers once preparation starts, and impossible after shipping', async () => {
    const mug = await addProduct('Mug', 5);
    const first = await placeOrder({ [mug]: 1 }, 10_000);
    const second = await placeOrder({ [mug]: 1 }, 10_000);
    for (const { id } of [first, second]) {
      await settle(id, 'confirmed');
      await asStaff('patch', `/orders/${id}/status`, { status: 'processing' }).expect(200);
    }
    await cancel(first.id).expect(409);
    await asStaff('post', `/orders/${first.id}/cancel`, {}, 'manager').expect(200);

    await asStaff('patch', `/orders/${second.id}/status`, { status: 'shipped' }).expect(200);
    await asStaff('post', `/orders/${second.id}/cancel`, {}, 'admin').expect(409);
  });

  it('never both cancels and confirms an order', async () => {
    const mug = await addProduct('Mug', 10);
    for (let round = 0; round < 5; round++) {
      const { id } = await placeOrder({ [mug]: 1 }, 10_000);
      await Promise.allSettled([cancel(id), settle(id, 'confirmed')]);
      const order = await OrderModel.findById(id).lean();
      expect(['cancelled', 'confirmed']).toContain(order?.status);
    }
    const sold = await OrderModel.countDocuments({ status: 'confirmed' });
    expect(await stockOf(mug)).toEqual({ available: 10 - sold, reserved: 0 });
  });
});

describe('viewing orders', () => {
  it('shows customers only their own orders', async () => {
    const mug = await addProduct('Mug', 5);
    const ashas = await placeOrder({ [mug]: 1 }, 10_000);
    const ravis = await placeOrder({ [mug]: 1 }, 10_000, RAVI);

    await send('get', `/orders/${ashas.id}`, undefined, RAVI).expect(404);
    await send('post', `/orders/${ashas.id}/cancel`, {}, RAVI).expect(404);
    const res = await send('get', `/orders?customerId=${ASHA}`, undefined, RAVI).expect(200);
    expect(res.body.data.orders.map((o: { id: string }) => o.id)).toEqual([ravis.id]);
    expect(res.body.data.orders[0].statusHistory[0]).not.toHaveProperty('actorId');
  });

  it('lets staff filter by status, customer and order number', async () => {
    const mug = await addProduct('Mug', 5);
    const ashas = await placeOrder({ [mug]: 1 }, 10_000);
    const ravis = await placeOrder({ [mug]: 1 }, 10_000, RAVI);
    await settle(ravis.id, 'confirmed');

    const ids = async (query: string) => {
      const res = await asStaff('get', `/orders?${query}`).expect(200);
      return res.body.data.orders.map((o: { id: string }) => o.id);
    };
    expect(await ids('')).toEqual([ravis.id, ashas.id]);
    expect(await ids('status=pending')).toEqual([ashas.id]);
    expect(await ids(`customerId=${RAVI}`)).toEqual([ravis.id]);
    expect(await ids(`orderNumber=${ashas.orderNumber.toLowerCase()}`)).toEqual([ashas.id]);
  });
});

it('does not delete a customer with an open order', async () => {
  await UserModel.create({
    _id: ASHA,
    name: 'Asha',
    email: 'asha@example.com',
    passwordHash: 'x',
    role: 'customer',
  });
  const mug = await addProduct('Mug', 5);
  const { id } = await placeOrder({ [mug]: 1 }, 10_000);
  const remove = () => asStaff('delete', `/customers/${ASHA}`, undefined, 'admin');

  await remove().expect(409);
  expect(await UserModel.exists({ _id: ASHA })).not.toBeNull();
  await send('post', `/orders/${id}/cancel`, {}).expect(200);
  await remove().expect(200);
  expect(await OrderModel.countDocuments()).toBe(1);
});
