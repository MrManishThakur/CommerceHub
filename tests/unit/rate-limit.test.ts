import express from 'express';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { errorHandler } from '../../src/middleware/error-handler';
import { createResetLimiter } from '../../src/middleware/rate-limit';

describe('the general limit', () => {
  const original = env.RATE_LIMIT_PER_MINUTE;
  afterEach(() => (env.RATE_LIMIT_PER_MINUTE = original));

  it('stops a client that sends too much, but not health checks or webhooks', async () => {
    env.RATE_LIMIT_PER_MINUTE = 3;
    const app = createApp();
    for (let i = 0; i < 3; i++) await request(app).get('/api/v1/cart').expect(401);
    const { body } = await request(app).get('/api/v1/cart').expect(429);
    expect(body).toMatchObject({ success: false, errors: [] });

    await request(app).get('/api/v1/health/live').expect(200);
    await request(app).post('/api/v1/webhooks/razorpay').expect(400); // no signature
  });
});

it('limits reset emails to one address, however it is written', async () => {
  const app = express();
  app.post('/', express.json(), createResetLimiter(), (_req, res) => void res.end());
  app.use(errorHandler);
  const ask = (email: string) => request(app).post('/').send({ email });
  for (let i = 0; i < 5; i++) await ask('asha@example.com').expect(200);
  await ask(' ASHA@example.com ').expect(429);
  await ask('ravi@example.com').expect(200);
});
