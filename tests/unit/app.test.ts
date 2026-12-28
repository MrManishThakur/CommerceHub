import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../../src/app';
import { errorHandler } from '../../src/middleware/error-handler';

const app = createApp();

describe('app middleware', () => {
  it('returns 503 but stays live without a database', async () => {
    const res = await request(app).get('/api/v1/health').expect(503);
    expect(res.body.errors).toEqual([{ path: 'database', message: 'down' }]);
    await request(app).get('/api/v1/health/live').expect(200);
  });

  it('returns the standard shape for unknown routes', async () => {
    const res = await request(app).get('/api/v1/nope').expect(404);
    expect(res.body).toEqual({
      success: false,
      message: 'Route not found: GET /api/v1/nope',
      errors: [],
    });
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"a":')
      .expect(400);
    expect(res.body.message).toBe('Malformed JSON body');
  });

  it('rejects an oversized body with 413', async () => {
    await request(app).post('/api/v1/health').send({ a: 'x'.repeat(101 * 1024) }).expect(413);
  });

  it('keeps a safe request ID and replaces an unsafe one', async () => {
    const safe = await request(app).get('/api/v1/health/live').set('X-Request-Id', 'abc-123');
    expect(safe.headers['x-request-id']).toBe('abc-123');
    const unsafe = await request(app).get('/api/v1/health/live').set('X-Request-Id', 'bad id!');
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('allows only configured CORS origins', async () => {
    const get = (origin: string) => request(app).get('/api/v1/health/live').set('Origin', origin);
    const allowed = await get('http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const blocked = await get('http://evil.example');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('errorHandler', () => {
  const failing = express();
  failing.get('/async', async () => {
    throw new Error('db password is hunter2');
  });
  failing.get('/zod', () => {
    z.object({ user: z.object({ age: z.number() }) }).parse({ user: { age: 'x' } });
  });
  failing.use(errorHandler);

  it('hides the details of unexpected async errors', async () => {
    const res = await request(failing).get('/async').expect(500);
    expect(res.body).toEqual({ success: false, message: 'Internal server error', errors: [] });
  });

  it('turns Zod errors into field errors', async () => {
    const res = await request(failing).get('/zod').expect(400);
    expect(res.body).toEqual({
      success: false,
      message: 'Validation failed',
      errors: [{ path: 'user.age', message: expect.any(String) }],
    });
  });
});
