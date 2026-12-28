import request from 'supertest';
import { createApp } from '../../src/app';
import { listProductsSchema } from '../../src/modules/products/product.schema';
import { slugify } from '../../src/utils/slug';
import { signAccessToken } from '../../src/utils/tokens';

// Everything here is rejected before the database is needed.
const app = createApp();
const ID = 'a'.repeat(24);
const as = (role: 'admin' | 'manager' | 'staff' | 'customer') =>
  `Bearer ${signAccessToken({ id: ID, role })}`;

describe('slugify', () => {
  it.each([
    ['Café Mug, 2 Pack', 'cafe-mug-2-pack'],
    ['  --Hello--  ', 'hello'],
    ['कमीज', ''],
  ])('turns "%s" into "%s"', (text, slug) => {
    expect(slugify(text)).toBe(slug);
  });
});

describe('catalog permissions', () => {
  const writes = [
    ['post', '/categories'],
    ['patch', `/categories/${ID}`],
    ['delete', `/categories/${ID}`],
    ['post', '/products'],
    ['patch', `/products/${ID}`],
    ['patch', `/products/${ID}/status`],
    ['delete', `/products/${ID}`],
  ] as const;

  it.each(writes)('%s %s needs a manager or admin', async (method, path) => {
    const send = () => request(app)[method](`/api/v1${path}`);
    await send().expect(401);
    await send().set('Authorization', as('customer')).expect(403);
    await send().set('Authorization', as('staff')).expect(403);
  });

  it('hides inactive products from guests and customers', async () => {
    const list = () => request(app).get('/api/v1/products?status=all');
    await list().expect(403);
    await list().set('Authorization', as('customer')).expect(403);
  });

  it('rejects a bad token on a public route', async () => {
    await request(app).get('/api/v1/products').set('Authorization', 'Bearer bad').expect(401);
  });
});

describe('catalog validation', () => {
  const product = { name: 'Mug', sku: 'MUG-1', pricePaise: 49900, categoryId: ID };

  it.each([
    ['a decimal price', { pricePaise: 499.5 }, 'pricePaise'],
    ['a text price', { pricePaise: '499' }, 'pricePaise'],
    ['a zero price', { pricePaise: 0 }, 'pricePaise'],
    ['a bad SKU', { sku: 'has space' }, 'sku'],
    ['a bad slug', { slug: 'Not A Slug' }, 'slug'],
    ['a bad category ID', { categoryId: 'abc' }, 'categoryId'],
    ['an attempt to set isActive', { isActive: true }, ''],
  ])('rejects %s', async (_name, change, path) => {
    const res = await request(app)
      .post('/api/v1/products')
      .set('Authorization', as('manager'))
      .send({ ...product, ...change })
      .expect(400);
    expect(res.body.errors[0].path).toBe(path);
  });

  it('rejects an empty update', async () => {
    await request(app)
      .patch(`/api/v1/products/${ID}`)
      .set('Authorization', as('manager'))
      .send({})
      .expect(400);
  });

  it.each([
    'limit=101',
    'page=0',
    'sort=name',
    'minPrice=200&maxPrice=100',
    'categoryId=abc',
    'q=a&q=b',
  ])('rejects the query %s', async (query) => {
    await request(app).get(`/api/v1/products?${query}`).expect(400);
  });

  it('applies list defaults', () => {
    expect(listProductsSchema.parse({})).toEqual({ page: 1, limit: 20, status: 'active' });
  });
});
