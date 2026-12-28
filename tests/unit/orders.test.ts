import request from 'supertest';
import { createApp } from '../../src/app';
import { getStockEffect, ORDER_STATUSES } from '../../src/modules/orders/order.status';
import { signAccessToken } from '../../src/utils/tokens';

const app = createApp();
const ID = 'a'.repeat(24);
type Role = 'admin' | 'manager' | 'staff' | 'customer';
const as = (role: Role) => `Bearer ${signAccessToken({ id: ID, role })}`;

it('allows exactly the planned status changes', () => {
  const allowed = ORDER_STATUSES.flatMap((from) =>
    ORDER_STATUSES.flatMap((to) => {
      const effect = getStockEffect(from, to);
      return effect ? [`${from} > ${to}: ${effect}`] : [];
    }),
  );
  expect(allowed).toEqual([
    'pending > confirmed: commit',
    'pending > cancelled: release',
    'pending > payment_failed: release',
    'confirmed > processing: none',
    'confirmed > cancelled: return',
    'processing > shipped: none',
    'processing > cancelled: return',
    'shipped > delivered: none',
  ]);
});

describe('order permissions', () => {
  it.each([
    ['post', '/orders', ['admin', 'manager', 'staff']],
    ['patch', `/orders/${ID}/status`, ['customer']],
    ['post', `/orders/${ID}/cancel`, ['staff']],
  ] as ['post' | 'patch', string, Role[]][])('%s %s is forbidden for %j', async (method, path, roles) => {
    await request(app)[method](`/api/v1${path}`).expect(401);
    for (const role of roles) {
      await request(app)[method](`/api/v1${path}`).set('Authorization', as(role)).expect(403);
    }
  });
});

describe('order validation', () => {
  const body = { addressId: ID, expectedTotalPaise: 100 };
  const checkout = (key: string | null, input: object) => {
    const req = request(app).post('/api/v1/orders').set('Authorization', as('customer'));
    if (key !== null) req.set('Idempotency-Key', key);
    return req.send(input);
  };

  it.each([
    ['no key', null, body],
    ['a short key', 'abc', body],
    ['an unsafe key', 'key with spaces in it', body],
    ['no total', 'k'.repeat(16), { addressId: ID }],
    ['a price list', 'k'.repeat(16), { ...body, items: [{ price: 1 }] }],
  ])('rejects a checkout with %s', async (_name, key, input) => {
    await checkout(key, input).expect(400);
  });

  it.each(['confirmed', 'cancelled', 'pending', 'payment_failed'])(
    'does not let staff set "%s" directly',
    async (status) => {
      await request(app)
        .patch(`/api/v1/orders/${ID}/status`)
        .set('Authorization', as('admin'))
        .send({ status })
        .expect(400);
    },
  );
});
