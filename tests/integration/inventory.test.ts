import request from 'supertest';
import { createApp } from '../../src/app';
import { withTransaction } from '../../src/config/database';
import { CategoryModel } from '../../src/modules/categories/category.model';
import { InventoryModel, MovementModel } from '../../src/modules/inventory/inventory.model';
import {
  commitStock,
  releaseStock,
  reserveStock,
} from '../../src/modules/inventory/inventory.service';
import { ProductModel } from '../../src/modules/products/product.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const ACTOR_ID = 'a'.repeat(24);
const MISSING_ID = 'f'.repeat(24);
let categoryId: string;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  await Promise.all([
    CategoryModel.deleteMany({}),
    ProductModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    MovementModel.deleteMany({}),
  ]);
  const res = await send('post', '/categories', { name: 'Home' }).expect(201);
  categoryId = res.body.data.category.id;
});

type Method = 'get' | 'post' | 'patch' | 'delete';
function send(method: Method, path: string, body?: object, role: 'manager' | 'staff' = 'manager') {
  const token = signAccessToken({ id: ACTOR_ID, role });
  return request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body);
}

const adjust = (id: string, quantity: number, reason = 'correction') =>
  send('post', `/inventory/${id}/adjustments`, { quantity, reason }, 'staff');

async function addProduct(name: string, stock = 0, active = true): Promise<string> {
  const body = { name, sku: name.replaceAll(' ', '-'), pricePaise: 10_000, categoryId };
  const res = await send('post', '/products', body).expect(201);
  const { id } = res.body.data.product;
  if (active) await send('patch', `/products/${id}/status`, { isActive: true }).expect(200);
  if (stock > 0) await adjust(id, stock, 'received').expect(201);
  return id;
}

async function stockOf(id: string) {
  const res = await send('get', `/inventory/${id}`).expect(200);
  const { available, reserved } = res.body.data.inventory;
  return { available, reserved };
}

/** The history must add up to the current stock. */
async function expectHistoryToMatch(id: string) {
  const movements = await MovementModel.find({ productId: id }).lean();
  const sum = (key: 'availableChange' | 'reservedChange') =>
    movements.reduce((total, movement) => total + movement[key], 0);
  expect(await stockOf(id)).toEqual({
    available: sum('availableChange'),
    reserved: sum('reservedChange'),
  });
}

describe('stock adjustments', () => {
  it('starts at zero, then records who changed what', async () => {
    const id = await addProduct('Mug');
    expect(await stockOf(id)).toEqual({ available: 0, reserved: 0 });

    const res = await adjust(id, 10, 'received').expect(201);
    expect(res.body.data.inventory).toMatchObject({ available: 10, isLowStock: false });
    await adjust(id, -3, 'damaged').expect(201);

    const history = await send('get', `/inventory/${id}/movements`).expect(200);
    expect(history.body.data.movements).toMatchObject([
      { availableChange: -3, availableAfter: 7, reason: 'damaged', actorId: ACTOR_ID },
      { availableChange: 10, availableAfter: 10, reason: 'received', type: 'adjustment' },
    ]);
    expect(history.body.meta.total).toBe(2);
  });

  it('refuses to go below zero and records nothing', async () => {
    const id = await addProduct('Mug', 2);
    const res = await adjust(id, -3).expect(409);
    expect(res.body).toMatchObject({
      message: 'Not enough stock',
      errors: [{ path: id, message: '2 available, 0 reserved' }],
    });
    expect(await stockOf(id)).toEqual({ available: 2, reserved: 0 });
    expect(await MovementModel.countDocuments({ productId: id })).toBe(1);
  });

  it('returns 404 for an unknown product', async () => {
    await send('get', `/inventory/${MISSING_ID}`).expect(404);
    await send('get', `/inventory/${MISSING_ID}/movements`).expect(404);
    await send('patch', `/inventory/${MISSING_ID}`, { lowStockThreshold: 1 }).expect(404);
    await adjust(MISSING_ID, 1).expect(404);
  });
});

describe('simultaneous requests', () => {
  it('lets only one of 30 requests take the last item', async () => {
    const id = await addProduct('Mug', 1);
    const results = await Promise.all(Array.from({ length: 30 }, () => adjust(id, -1)));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(29);
    expect(await stockOf(id)).toEqual({ available: 0, reserved: 0 });
    await expectHistoryToMatch(id);
  });

  it('reserves exactly the stock that exists', async () => {
    const id = await addProduct('Mug', 5);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        withTransaction((session) => reserveStock(id, 1, session)),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(await stockOf(id)).toEqual({ available: 0, reserved: 5 });
    await expectHistoryToMatch(id);
  });
});

describe('reservations', () => {
  it('moves stock through reserve, release and sale', async () => {
    const id = await addProduct('Mug', 10);
    await withTransaction((session) => reserveStock(id, 4, session));
    expect(await stockOf(id)).toEqual({ available: 6, reserved: 4 });

    await withTransaction((session) => releaseStock(id, 1, session));
    await withTransaction((session) => commitStock(id, 3, session));
    expect(await stockOf(id)).toEqual({ available: 7, reserved: 0 });

    // Nothing is reserved any more, so neither can happen twice.
    await expect(withTransaction((s) => releaseStock(id, 1, s))).rejects.toThrow('Not enough');
    await expect(withTransaction((s) => commitStock(id, 1, s))).rejects.toThrow('Not enough');
    await expectHistoryToMatch(id);
  });

  it('undoes every reservation when a later one fails', async () => {
    const mug = await addProduct('Mug', 5);
    const lamp = await addProduct('Lamp', 1);
    await expect(
      withTransaction(async (session) => {
        await reserveStock(mug, 2, session);
        await reserveStock(lamp, 2, session);
      }),
    ).rejects.toThrow('Not enough stock');
    expect(await stockOf(mug)).toEqual({ available: 5, reserved: 0 });
    await expectHistoryToMatch(mug);
  });

  it.each([0, -1, 1.5, NaN])('refuses the quantity %s', async (quantity) => {
    const id = await addProduct('Mug', 5);
    await expect(withTransaction((s) => reserveStock(id, quantity, s))).rejects.toThrow('Invalid');
    expect(await stockOf(id)).toEqual({ available: 5, reserved: 0 });
  });
});

describe('low stock', () => {
  it('lists active products at or below their threshold, emptiest first', async () => {
    const mug = await addProduct('Mug', 5);
    await addProduct('Lamp', 6);
    const chair = await addProduct('Chair', 2);
    await addProduct('Draft', 0, false);

    const res = await send('get', '/inventory/low-stock', undefined, 'staff').expect(200);
    expect(res.body.data.items).toEqual([
      { productId: chair, name: 'Chair', sku: 'CHAIR', available: 2, reserved: 0, lowStockThreshold: 5 },
      { productId: mug, name: 'Mug', sku: 'MUG', available: 5, reserved: 0, lowStockThreshold: 5 },
    ]);
    expect(res.body.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 });

    await send('patch', `/inventory/${mug}`, { lowStockThreshold: 4 }).expect(200);
    const after = await send('get', '/inventory/low-stock?limit=1').expect(200);
    expect(after.body.meta.total).toBe(1);
  });

  it('returns an empty list when nothing is low', async () => {
    const res = await send('get', '/inventory/low-stock').expect(200);
    expect(res.body.data.items).toEqual([]);
    expect(res.body.meta.total).toBe(0);
  });
});

describe('deleting products', () => {
  it('is blocked while stock is reserved, and keeps the history', async () => {
    const id = await addProduct('Mug', 3, false);
    await withTransaction((session) => reserveStock(id, 1, session));
    await send('delete', `/products/${id}`).expect(409);
    await send('get', `/products/${id}`).expect(200);

    await withTransaction((session) => releaseStock(id, 1, session));
    await send('delete', `/products/${id}`).expect(200);
    expect(await InventoryModel.countDocuments()).toBe(0);
    expect(await MovementModel.countDocuments({ productId: id })).toBe(3);
  });
});
