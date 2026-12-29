import express, { type Express } from 'express';
import request from 'supertest';
import { connectRedis, disconnectRedis, getRedisStatus, tryRedis } from '../../src/config/redis';
import { errorHandler } from '../../src/middleware/error-handler';
import { createLoginLimiter } from '../../src/middleware/rate-limit';
import { cached, invalidateProductCache } from '../../src/modules/products/product.cache';

/** A server whose logins always fail. */
function createLoginServer(): Express {
  const app = express();
  app.post('/login', express.json(), createLoginLimiter(), (_req, res) => {
    res.status(401).end();
  });
  app.use(errorHandler);
  return app;
}

async function expectSixthLoginBlocked() {
  const app = createLoginServer();
  const login = () => request(app).post('/login').send({ email: 'asha@example.com' });
  for (let i = 0; i < 5; i++) await login().expect(401);
  await login().expect(429);
}

async function expectNoCaching() {
  const load = jest.fn(async () => ({ value: 1 }));
  expect(await cached('item', 60, load)).toEqual({ value: 1 });
  await invalidateProductCache();
  expect(await cached('item', 60, load)).toEqual({ value: 1 });
  expect(load).toHaveBeenCalledTimes(2);
}

describe('without REDIS_URL', () => {
  it('is reported as disabled', async () => {
    expect(await getRedisStatus()).toBe('disabled');
  });
  it('still limits logins', expectSixthLoginBlocked);
  it('loads without caching', expectNoCaching);
});

describe('when Redis cannot be reached', () => {
  beforeAll(() => connectRedis('redis://127.0.0.1:1')); // nothing listens on port 1
  afterAll(disconnectRedis);

  it('is reported as down', async () => {
    expect(await getRedisStatus()).toBe('down');
    expect(await tryRedis((redis) => redis.get('x'))).toBeNull();
  });
  it('still limits logins', expectSixthLoginBlocked);
  it('loads without caching', expectNoCaching);
});
