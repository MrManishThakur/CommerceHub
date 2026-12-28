import request from 'supertest';
import { createApp } from '../../src/app';
import { CartModel } from '../../src/modules/cart/cart.model';
import { InventoryModel } from '../../src/modules/inventory/inventory.model';
import { ProductModel } from '../../src/modules/products/product.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const ASHA = 'a'.repeat(24);
const RAVI = 'b'.repeat(24);
const MISSING_ID = 'f'.repeat(24);

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(() =>
  Promise.all([
    CartModel.deleteMany({}),
    ProductModel.deleteMany({}),
    InventoryModel.deleteMany({}),
  ]),
);

type Method = 'get' | 'post' | 'patch' | 'delete';
const send = (method: Method, path = '', body?: object, id = ASHA) =>
  request(app)
    [method](`/api/v1/cart${path}`)
    .set('Authorization', `Bearer ${signAccessToken({ id, role: 'customer' })}`)
    .send(body);
const add = (productId: string, quantity = 1) => send('post', '/items', { productId, quantity });
const getCart = async (id = ASHA) => (await send('get', '', undefined, id).expect(200)).body.data.cart;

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

describe('changing the cart', () => {
  it('adds, updates, removes and clears items', async () => {
    const mug = await addProduct('Mug', 10, 20_000);
    const lamp = await addProduct('Lamp', 10, 50_000);
    expect(await getCart()).toMatchObject({ items: [], subtotalPaise: 0 });

    await add(mug, 2).expect(200);
    await add(lamp).expect(200);
    const res = await add(mug, 1).expect(200); // adds to the existing item
    expect(res.body.data.cart).toMatchObject({
      items: [
        { productId: mug, quantity: 3, unitPricePaise: 20_000, lineTotalPaise: 60_000 },
        { productId: lamp, quantity: 1 },
      ],
      itemCount: 4,
      subtotalPaise: 110_000,
      canCheckout: true,
    });

    const updated = await send('patch', `/items/${mug}`, { quantity: 1 }).expect(200);
    expect(updated.body.data.cart.subtotalPaise).toBe(70_000);

    await send('delete', `/items/${lamp}`).expect(200);
    await send('delete', `/items/${lamp}`).expect(200); // repeating is harmless
    expect(await getCart()).toMatchObject({ items: [{ productId: mug }], itemCount: 1 });

    await send('delete').expect(200);
    expect(await getCart()).toMatchObject({ items: [], canCheckout: false });
  });

  it('keeps every simultaneous add, including the first', async () => {
    const mug = await addProduct('Mug', 50);
    const results = await Promise.all(Array.from({ length: 10 }, () => add(mug)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await getCart()).toMatchObject({ items: [{ quantity: 10 }], itemCount: 10 });
  });

  it('keeps carts separate', async () => {
    const mug = await addProduct('Mug', 10);
    await add(mug).expect(200);
    expect((await getCart(RAVI)).items).toEqual([]);
    await send('patch', `/items/${mug}`, { quantity: 5 }, RAVI).expect(404);
    await send('delete', '', undefined, RAVI).expect(200);
    expect((await getCart()).itemCount).toBe(1);
  });

  it('rejects unknown and inactive products', async () => {
    await add(MISSING_ID).expect(404);
    const mug = await addProduct('Mug', 10);
    await ProductModel.updateOne({ _id: mug }, { isActive: false });
    await add(mug).expect(404);
    expect((await getCart()).items).toEqual([]);
  });

  it('limits quantity and the number of products', async () => {
    const mug = await addProduct('Mug', 500);
    await add(mug, 99).expect(200);
    await add(mug, 1).expect(409);

    const items = Array.from({ length: 50 }, (_, i) => ({
      productId: i.toString(16).padStart(24, '0'),
      quantity: 1,
      seenPricePaise: 1,
    }));
    await CartModel.updateOne({ _id: ASHA }, { items });
    await add(mug).expect(409);
  });
});

describe('price tampering', () => {
  it('ignores what the client thinks the price is', async () => {
    const mug = await addProduct('Mug', 10, 20_000);
    const body = { productId: mug, quantity: 1 };
    await send('post', '/items', { ...body, pricePaise: 1 }).expect(400);
    await send('post', '/items', { ...body, unitPricePaise: 1 }).expect(400);
    await add(mug).expect(200);
    await send('patch', `/items/${mug}`, { quantity: 1, seenPricePaise: 1 }).expect(400);
    expect((await getCart()).subtotalPaise).toBe(20_000);

    // Even a changed value in the database does not affect the total.
    await CartModel.updateOne({ _id: ASHA }, { 'items.0.seenPricePaise': 1 });
    expect((await getCart()).subtotalPaise).toBe(20_000);
  });
});

describe('changes after adding', () => {
  it('uses the new price and reports the old one until the customer accepts it', async () => {
    const mug = await addProduct('Mug', 10, 20_000);
    await add(mug, 2).expect(200);
    await ProductModel.updateOne({ _id: mug }, { pricePaise: 25_000 });

    expect(await getCart()).toMatchObject({
      items: [{ unitPricePaise: 25_000, previousPricePaise: 20_000 }],
      subtotalPaise: 50_000,
      canCheckout: true,
    });
    const res = await send('patch', `/items/${mug}`, { quantity: 2 }).expect(200);
    expect(res.body.data.cart.items[0].previousPricePaise).toBeNull();
  });

  it('flags inactive and deleted products and leaves them out of the total', async () => {
    const mug = await addProduct('Mug', 10, 20_000);
    const lamp = await addProduct('Lamp', 10, 50_000);
    const chair = await addProduct('Chair', 10, 70_000);
    for (const id of [mug, lamp, chair]) await add(id).expect(200);
    await ProductModel.updateOne({ _id: lamp }, { isActive: false });
    await ProductModel.deleteOne({ _id: chair });

    expect(await getCart()).toMatchObject({
      items: [
        { issue: null },
        { name: 'Lamp', issue: 'unavailable', unitPricePaise: null },
        { name: null, issue: 'unavailable' },
      ],
      subtotalPaise: 20_000,
      canCheckout: false,
    });
  });
});

describe('stock', () => {
  it('rejects more than is available, counting what is already in the cart', async () => {
    const mug = await addProduct('Mug', 3);
    await add(mug, 2).expect(200);
    const res = await add(mug, 2).expect(409);
    expect(res.body.message).toBe('Only 3 available');
    expect((await getCart()).itemCount).toBe(2);

    const soldOut = await addProduct('Lamp', 0);
    expect((await add(soldOut).expect(409)).body.message).toBe('Out of stock');
  });

  it('flags items when stock runs low after adding, and holds nothing', async () => {
    const mug = await addProduct('Mug', 5);
    await add(mug, 5).expect(200);
    expect(await InventoryModel.findById(mug).lean()).toMatchObject({ available: 5, reserved: 0 });

    await InventoryModel.updateOne({ _id: mug }, { available: 2 });
    expect(await getCart()).toMatchObject({
      items: [{ issue: 'insufficient_stock', availableQuantity: 2 }],
      canCheckout: false,
    });
    await InventoryModel.updateOne({ _id: mug }, { available: 0 });
    expect((await getCart()).items[0].issue).toBe('out_of_stock');
  });
});
