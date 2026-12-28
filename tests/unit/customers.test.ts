import request from 'supertest';
import { createApp } from '../../src/app';
import { addressSchema } from '../../src/modules/customers/customer.schema';
import { signAccessToken } from '../../src/utils/tokens';
import { escapeRegExp } from '../../src/utils/validation';

// Everything here is rejected before the database is needed.
const app = createApp();
const ID = 'a'.repeat(24);
type Role = 'admin' | 'manager' | 'staff' | 'customer';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const as = (role: Role) => `Bearer ${signAccessToken({ id: ID, role })}`;

describe('customer and user permissions', () => {
  const routes: [Method, string, Role[]][] = [
    ['get', '/customers/me', ['admin', 'manager', 'staff']],
    ['patch', '/customers/me', ['admin', 'manager', 'staff']],
    ['post', '/customers/me/addresses', ['admin', 'manager', 'staff']],
    ['put', `/customers/me/addresses/${ID}`, ['admin', 'manager', 'staff']],
    ['delete', `/customers/me/addresses/${ID}`, ['admin', 'manager', 'staff']],
    ['put', '/customers/me/default-address', ['admin', 'manager', 'staff']],
    ['get', '/customers', ['staff', 'customer']],
    ['get', `/customers/${ID}`, ['staff', 'customer']],
    ['post', '/customers', ['staff', 'customer']],
    ['patch', `/customers/${ID}`, ['staff', 'customer']],
    ['delete', `/customers/${ID}`, ['manager', 'staff', 'customer']],
    ['get', '/users', ['manager', 'staff', 'customer']],
    ['get', `/users/${ID}`, ['manager', 'staff', 'customer']],
    ['patch', `/users/${ID}`, ['manager', 'staff', 'customer']],
  ];

  it.each(routes)('%s %s is forbidden for %j', async (method, path, forbidden) => {
    await request(app)[method](`/api/v1${path}`).expect(401);
    for (const role of forbidden) {
      await request(app)[method](`/api/v1${path}`).set('Authorization', as(role)).expect(403);
    }
  });
});

describe('address validation', () => {
  const address = {
    fullName: 'Asha Rao',
    phone: '+919876543210',
    line1: '1 MG Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
  };

  it('defaults to India', () => {
    expect(addressSchema.parse(address)).toEqual({ ...address, line2: '', country: 'IN' });
  });

  it('checks the PIN code only for India', () => {
    expect(addressSchema.safeParse({ ...address, postalCode: '56001' }).success).toBe(false);
    const uk = { ...address, postalCode: 'SW1A 1AA', country: 'GB' };
    expect(addressSchema.safeParse(uk).success).toBe(true);
  });

  it.each([
    ['a local phone number', { phone: '9876543210' }],
    ['a blank city', { city: '  ' }],
    ['a full country name', { country: 'India' }],
    ['an unknown field', { customerId: ID }],
  ])('rejects %s', (_name, change) => {
    expect(addressSchema.safeParse({ ...address, ...change }).success).toBe(false);
  });
});

it('escapeRegExp makes special characters literal', () => {
  const text = 'a.*+?^${}()|[]\\b';
  expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
  expect(new RegExp(escapeRegExp('.*')).test('anything')).toBe(false);
});
