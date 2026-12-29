import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectRedis, disconnectRedis, tryRedis } from '../../src/config/redis';
import { CategoryModel } from '../../src/modules/categories/category.model';
import { cached, invalidateProductCache } from '../../src/modules/products/product.cache';
import { ProductModel } from '../../src/modules/products/product.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';
const app = createApp();
const manager = `Bearer ${signAccessToken({ id: 'a'.repeat(24), role: 'manager' })}`;

let prefix: string;
let redis: Redis;
let productId: string;
let categoryId: string;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  prefix = `test-${randomUUID()}:`;
  await connectRedis(REDIS_URL, prefix);
  const client = await tryRedis(async (r) => r);
  if (!client) throw new Error(`These tests need Redis at ${REDIS_URL}`);
  redis = client;

  await Promise.all([ProductModel.deleteMany({}), CategoryModel.deleteMany({})]);
  categoryId = (await CategoryModel.create({ name: 'Kitchen', slug: 'kitchen' })).id;
  const mug = { name: 'Mug', slug: 'mug', sku: 'MUG', pricePaise: 100, categoryId, isActive: true };
  productId = (await ProductModel.create(mug)).id;
});
afterEach(async () => {
  const keys = redis.status === 'ready' ? await redis.keys(`${prefix}*`) : [];
  if (keys.length) await redis.del(keys.map((key) => key.slice(prefix.length)));
  await disconnectRedis();
});

const get = (path: string) => request(app).get(`/api/v1${path}`);
const edit = (path: string, body: object) =>
  request(app).patch(`/api/v1${path}`).set('Authorization', manager).send(body);
const priceAt = async (path: string): Promise<number> => {
  const { data } = (await get(path).expect(200)).body;
  return (data.product ?? data.products[0]).pricePaise;
};
/** Changes MongoDB without telling the API, so a cached copy can be recognized. */
const changeBehindTheApi = (pricePaise: number) =>
  ProductModel.updateOne({ _id: productId }, { pricePaise });

describe('product cache', () => {
  const paths = () => [
    `/products/${productId}`,
    '/products/slug/mug',
    '/products',
    `/products?categoryId=${categoryId}&sort=price_asc`,
  ];

  it('loads on a miss, then answers from Redis with the same body', async () => {
    for (const path of paths()) {
      const miss = await get(path).expect(200);
      await changeBehindTheApi(999);
      const hit = await get(path).expect(200);
      expect(hit.body).toEqual(miss.body);
      await changeBehindTheApi(100);
    }
  });

  it('shows a price change at once on every page', async () => {
    for (const path of paths()) expect(await priceAt(path)).toBe(100);
    await edit(`/products/${productId}`, { pricePaise: 200 }).expect(200);
    for (const path of paths()) expect(await priceAt(path)).toBe(200);
  });

  it('hides a deactivated product at once, and shows it again', async () => {
    for (const path of paths()) await get(path).expect(200);
    await edit(`/products/${productId}/status`, { isActive: false }).expect(200);
    await get(`/products/${productId}`).expect(404);
    await get('/products/slug/mug').expect(404);
    expect((await get('/products').expect(200)).body.data.products).toEqual([]);
    // The 404 must not have been cached.
    await edit(`/products/${productId}/status`, { isActive: true }).expect(200);
    await get(`/products/${productId}`).expect(200);
  });

  it('updates lists when a category moves', async () => {
    const home = await CategoryModel.create({ name: 'Home', slug: 'home' });
    const list = async () =>
      (await get(`/products?categoryId=${home.id}`).expect(200)).body.data.products.length;
    expect(await list()).toBe(0);
    await edit(`/categories/${categoryId}`, { parentId: home.id }).expect(200);
    expect(await list()).toBe(1);
  });

  it('gives staff live data, and does not cache rare searches', async () => {
    await get('/products').expect(200);
    await get(`/products/${productId}`).expect(200);
    await changeBehindTheApi(300);
    const asManager = await get(`/products/${productId}`).set('Authorization', manager).expect(200);
    expect(asManager.body.data.product.pricePaise).toBe(300);

    for (const query of ['q=mug', 'minPrice=1', 'maxPrice=900']) {
      await changeBehindTheApi(300);
      expect(await priceAt(`/products?${query}`)).toBe(300);
      await changeBehindTheApi(400);
      expect(await priceAt(`/products?${query}`)).toBe(400);
    }
  });

  it('never keeps old data that a slow reader saves after a change', async () => {
    const slow = await cached('race', 60, async () => {
      await invalidateProductCache(); // the change lands while this reader is loading
      return { price: 'old' };
    });
    expect(slow).toEqual({ price: 'old' });
    expect(await cached('race', 60, async () => ({ price: 'new' }))).toEqual({ price: 'new' });
  });

  it('gives every key an expiry time', async () => {
    for (const path of paths()) await get(path).expect(200);
    await request(app).post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x' });
    const keys = await redis.keys(`${prefix}*`);
    expect(keys).toHaveLength(7); // version, 4 pages, 2 rate limits
    for (const key of keys) expect(await redis.ttl(key.slice(prefix.length))).toBeGreaterThan(0);
  });
});

describe('when Redis fails', () => {
  it('keeps working, and shows changes made during the outage afterwards', async () => {
    expect(await priceAt(`/products/${productId}`)).toBe(100); // now cached
    redis.disconnect();
    await once(redis, 'end');

    expect((await get('/health').expect(200)).body.data.redis).toBe('down');
    expect(await priceAt(`/products/${productId}`)).toBe(100);
    await edit(`/products/${productId}`, { pricePaise: 200 }).expect(200);
    expect(await priceAt(`/products/${productId}`)).toBe(200);

    await redis.connect();
    expect((await get('/health').expect(200)).body.data.redis).toBe('up');
    // The old copy is still in Redis, but must not be used.
    expect(await priceAt(`/products/${productId}`)).toBe(200);
  });

  it('does not wait long for a Redis that stops answering', async () => {
    await get(`/products/${productId}`).expect(200);
    await redis.client('PAUSE', 1500, 'ALL');
    const start = Date.now();
    expect(await priceAt(`/products/${productId}`)).toBe(100);
    expect(Date.now() - start).toBeLessThan(1200);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });
});

describe('rate limits', () => {
  const login = (server: typeof app, email = 'asha@example.com') =>
    request(server).post('/api/v1/auth/login').send({ email, password: 'wrong-password' });

  it('shares one limit between two servers', async () => {
    const servers = [createApp(), createApp()];
    for (let i = 0; i < 5; i++) await login(servers[i % 2]!).expect(401);
    for (const server of servers) await login(server).expect(429);
    await login(servers[0]!, 'ravi@example.com').expect(401); // another account is unaffected
  });

  it('counts simultaneous attempts exactly', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => login(app)));
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(7);
  });

  it('does not put email addresses in Redis', async () => {
    await login(app).expect(401);
    const keys = (await redis.keys(`${prefix}rate-limit:*`)).join();
    expect(keys).toContain('rate-limit:login:');
    expect(keys).not.toContain('asha');
  });
});
