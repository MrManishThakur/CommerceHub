import request from 'supertest';
import { createApp } from '../../src/app';
import { signAccessToken } from '../../src/utils/tokens';

// Everything here is rejected before the database is needed.
const app = createApp();
const ID = 'a'.repeat(24);
const as = (role: 'staff' | 'customer') => `Bearer ${signAccessToken({ id: ID, role })}`;

it.each([
  ['get', '/low-stock'],
  ['get', `/${ID}`],
  ['patch', `/${ID}`],
  ['post', `/${ID}/adjustments`],
  ['get', `/${ID}/movements`],
] as const)('%s /inventory%s is not for guests or customers', async (method, path) => {
  const url = `/api/v1/inventory${path}`;
  await request(app)[method](url).expect(401);
  await request(app)[method](url).set('Authorization', as('customer')).expect(403);
});

it.each([
  ['zero', { quantity: 0 }],
  ['a fraction', { quantity: 1.5 }],
  ['text', { quantity: '5' }],
  ['a huge number', { quantity: 1_000_001 }],
  ['an unknown reason', { reason: 'because' }],
  ['a direct stock value', { available: 100 }],
])('rejects an adjustment with %s', async (_name, change) => {
  await request(app)
    .post(`/api/v1/inventory/${ID}/adjustments`)
    .set('Authorization', as('staff'))
    .send({ quantity: 1, reason: 'received', ...change })
    .expect(400);
});

it('rejects a negative threshold', async () => {
  await request(app)
    .patch(`/api/v1/inventory/${ID}`)
    .set('Authorization', as('staff'))
    .send({ lowStockThreshold: -1 })
    .expect(400);
});
