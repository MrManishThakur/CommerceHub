import request from 'supertest';
import { createApp } from '../../src/app';
import { buildCartView, type CartProduct } from '../../src/modules/cart/cart.view';
import { signAccessToken } from '../../src/utils/tokens';

const app = createApp();
const ID = 'a'.repeat(24);
const as = (role: 'admin' | 'customer') => `Bearer ${signAccessToken({ id: ID, role })}`;

describe('buildCartView', () => {
  const mug: CartProduct = {
    name: 'Mug',
    slug: 'mug',
    sku: 'MUG',
    pricePaise: 49_900,
    isActive: true,
  };
  const view = (
    quantity: number,
    product: CartProduct | null,
    available: number,
    seenPricePaise = 49_900,
  ) =>
    buildCartView(
      [{ productId: 'p1', quantity, seenPricePaise }],
      new Map(product ? [['p1', product]] : []),
      new Map([['p1', available]]),
    );

  it('totals items at the current price', () => {
    const cart = view(3, mug, 3);
    expect(cart).toMatchObject({ itemCount: 3, subtotalPaise: 149_700, canCheckout: true });
    expect(cart.items[0]).toMatchObject({ issue: null, previousPricePaise: null });
  });

  it('charges the new price and reports the old one', () => {
    const cart = view(2, { ...mug, pricePaise: 54_900 }, 5);
    expect(cart.subtotalPaise).toBe(109_800);
    expect(cart.items[0]?.previousPricePaise).toBe(49_900);
  });

  it.each([
    ['unavailable', 1, { ...mug, isActive: false }, 5, null],
    ['unavailable', 1, null, 0, null],
    ['out_of_stock', 1, mug, 0, null],
    ['insufficient_stock', 4, mug, 3, 3],
  ] as const)('reports %s and leaves it out of the subtotal', (issue, quantity, product, stock, left) => {
    const cart = view(quantity, product, stock);
    expect(cart).toMatchObject({ subtotalPaise: 0, canCheckout: false });
    expect(cart.items[0]).toMatchObject({ issue, availableQuantity: left });
  });

  it('cannot check out an empty cart', () => {
    expect(buildCartView([], new Map(), new Map())).toEqual({
      items: [],
      itemCount: 0,
      subtotalPaise: 0,
      canCheckout: false,
    });
  });
});

describe('cart requests', () => {
  it.each([
    ['get', ''],
    ['delete', ''],
    ['post', '/items'],
    ['patch', `/items/${ID}`],
    ['delete', `/items/${ID}`],
  ] as const)('%s /cart%s is only for customers', async (method, path) => {
    await request(app)[method](`/api/v1/cart${path}`).expect(401);
    await request(app)[method](`/api/v1/cart${path}`).set('Authorization', as('admin')).expect(403);
  });

  it.each([
    ['a price', { pricePaise: 1 }],
    ['another customer', { customerId: ID }],
    ['a zero quantity', { quantity: 0 }],
    ['a negative quantity', { quantity: -1 }],
    ['a fraction', { quantity: 1.5 }],
    ['too many', { quantity: 100 }],
    ['a bad product ID', { productId: 'abc' }],
  ])('rejects %s', async (_name, change) => {
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', as('customer'))
      .send({ productId: ID, quantity: 1, ...change })
      .expect(400);
  });
});
