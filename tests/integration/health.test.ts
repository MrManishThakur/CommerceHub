import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);

describe('health endpoints', () => {
  it('reports the database as up', async () => {
    const res = await request(app).get('/api/v1/health').expect(200);
    expect(res.body).toEqual({
      success: true,
      message: 'OK',
      data: { status: 'ok', database: 'up', redis: 'disabled', uptimeSeconds: expect.any(Number) },
      meta: {},
    });
  });

  it('returns 503 but stays live when the database is down', async () => {
    await mongoose.disconnect();
    const res = await request(app).get('/api/v1/health').expect(503);
    expect(res.body).toEqual({
      success: false,
      message: 'Service unavailable',
      errors: [{ path: 'database', message: 'down' }],
    });
    await request(app).get('/api/v1/health/live').expect(200);
  });
});
