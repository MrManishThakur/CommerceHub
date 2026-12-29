import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../../src/app';
import { sendEmail } from '../../src/config/mailer';
import { SessionModel } from '../../src/modules/auth/session.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { UserModel, type Role } from '../../src/modules/users/user.model';
import { createUser } from '../../src/modules/users/user.service';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

jest.mock('../../src/config/mailer', () => ({ sendEmail: jest.fn() }));
const sendEmailMock = jest.mocked(sendEmail);

const PASSWORD = 'a-good-password-1';
const MISSING_ID = 'f'.repeat(24);
const address = {
  fullName: 'Asha Rao',
  phone: '+919876543210',
  line1: '1 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
};
let app: Express;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  app = createApp();
  sendEmailMock.mockReset().mockResolvedValue(undefined);
  await Promise.all([
    UserModel.deleteMany({}),
    CustomerModel.deleteMany({}),
    SessionModel.deleteMany({}),
  ]);
});

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

/** Creates a user directly and returns a function that sends requests as them. */
async function signIn(name: string, role: Role) {
  const email = `${name.toLowerCase().replaceAll(' ', '.')}@example.com`;
  const { id } = await createUser({ name, email, password: PASSWORD }, role);
  const token = signAccessToken({ id, role });
  const send = (method: Method, path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body);
  return { id, email, send };
}

const login = (email: string) =>
  request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });

describe('own profile', () => {
  it('exists right after registration and can be updated', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Asha', email: 'asha@example.com', password: PASSWORD })
      .expect(201);
    const me = (method: 'get' | 'patch') =>
      request(app)
        [method]('/api/v1/customers/me')
        .set('Authorization', `Bearer ${res.body.data.accessToken}`);

    const before = await me('get').expect(200);
    expect(before.body.data.customer).toMatchObject({ name: 'Asha', phone: null, addresses: [] });

    const after = await me('patch').send({ phone: '+919876543210' }).expect(200);
    expect(after.body.data.customer).toMatchObject({ name: 'Asha', phone: '+919876543210' });
    await me('patch').send({ email: 'new@example.com' }).expect(400);
  });
});

describe('customer isolation', () => {
  it("does not let one customer read or change another customer's data", async () => {
    const asha = await signIn('Asha', 'customer');
    const ravi = await signIn('Ravi', 'customer');
    const added = await asha.send('post', '/customers/me/addresses', address).expect(201);
    const addressId = added.body.data.addresses[0].id;

    // By customer ID
    await ravi.send('get', `/customers/${asha.id}`).expect(403);
    await ravi.send('patch', `/customers/${asha.id}`, { name: 'Hacked' }).expect(403);
    await ravi.send('delete', `/customers/${asha.id}`).expect(403);
    await ravi.send('get', '/customers').expect(403);

    // By guessing an address ID
    const stolen = { ...address, line1: 'Hacked' };
    await ravi.send('put', `/customers/me/addresses/${addressId}`, stolen).expect(404);
    await ravi.send('delete', `/customers/me/addresses/${addressId}`).expect(404);
    await ravi.send('put', '/customers/me/default-address', { addressId }).expect(404);

    // By adding an ID to a request for their own data
    const own = await ravi.send('get', `/customers/me?id=${asha.id}`).expect(200);
    expect(own.body.data.customer).toMatchObject({ id: ravi.id, addresses: [] });
    await ravi.send('patch', '/customers/me', { id: asha.id, name: 'Hacked' }).expect(400);

    const res = await asha.send('get', '/customers/me').expect(200);
    expect(res.body.data.customer).toMatchObject({
      name: 'Asha',
      addresses: [{ id: addressId, line1: '1 MG Road' }],
    });
  });
});

describe('addresses', () => {
  it('always has exactly one default', async () => {
    const { send } = await signIn('Asha', 'customer');
    const lines = (res: { body: { data: { addresses: { line1: string; isDefault: boolean }[] } } }) =>
      res.body.data.addresses.map((a) => `${a.line1}${a.isDefault ? '*' : ''}`);
    const add = (line1: string) => send('post', '/customers/me/addresses', { ...address, line1 });

    expect(lines(await add('A'))).toEqual(['A*']);
    const res = await add('B');
    expect(lines(res)).toEqual(['A*', 'B']);
    const [a, b] = res.body.data.addresses.map((x: { id: string }) => x.id);

    const changed = await send('put', '/customers/me/default-address', { addressId: b }).expect(200);
    expect(lines(changed)).toEqual(['A', 'B*']);

    // Replacing keeps the ID and the default.
    const replaced = await send('put', `/customers/me/addresses/${b}`, { ...address, line1: 'C' });
    expect(lines(replaced)).toEqual(['A', 'C*']);

    expect(lines(await send('delete', `/customers/me/addresses/${b}`).expect(200))).toEqual(['A*']);
    expect(lines(await send('delete', `/customers/me/addresses/${a}`).expect(200))).toEqual([]);
    await send('delete', `/customers/me/addresses/${a}`).expect(404);
  });

  it('never saves more than 10, even with simultaneous requests', async () => {
    const { send } = await signIn('Asha', 'customer');
    const results = await Promise.all(
      Array.from({ length: 14 }, () => send('post', '/customers/me/addresses', address)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });
});

describe('managing customers', () => {
  it('searches by name, email and phone', async () => {
    const manager = await signIn('Meera', 'manager');
    const asha = await signIn('Asha Rao', 'customer');
    await signIn('Ravi Kumar', 'customer');
    await asha.send('patch', '/customers/me', { phone: '+919876543210' }).expect(200);

    const search = async (query: string) => {
      const res = await manager.send('get', `/customers?${query}`).expect(200);
      return res.body.data.customers.map((c: { name: string }) => c.name);
    };
    expect(await search('')).toEqual(['Ravi Kumar', 'Asha Rao']); // staff are not listed
    expect(await search('q=rao')).toEqual(['Asha Rao']);
    expect(await search('q=RAVI.KUMAR@')).toEqual(['Ravi Kumar']);
    expect(await search('q=%2B9198')).toEqual(['Asha Rao']);
    expect(await search('q=9198')).toEqual(['Asha Rao']);
    expect(await search('q=.*')).toEqual([]);
    expect(await search('status=disabled')).toEqual([]);
  });

  it('creates a customer who sets their own password by email', async () => {
    const manager = await signIn('Meera', 'manager');
    const sent = new Promise<Parameters<typeof sendEmail>[0]>((resolve) => {
      sendEmailMock.mockImplementationOnce(async (email) => resolve(email));
    });
    const body = { name: 'Asha', email: 'asha@example.com', phone: '+919876543210' };
    const res = await manager.send('post', '/customers', body).expect(201);
    expect(res.body.data.customer).toMatchObject({ ...body, addresses: [] });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);

    const { to, text } = await sent;
    expect(to).toBe(body.email);
    const token = /token=([\w-]+)/.exec(text)![1];
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: PASSWORD })
      .expect(200);
    await login(body.email).expect(200);

    await manager.send('post', '/customers', body).expect(409);
  });

  it('does not treat a staff account as a customer', async () => {
    const admin = await signIn('Admin', 'admin');
    const staff = await signIn('Sam', 'staff');
    await admin.send('get', `/customers/${staff.id}`).expect(404);
    await admin.send('patch', `/customers/${staff.id}`, { name: 'X' }).expect(404);
    await admin.send('delete', `/customers/${staff.id}`).expect(404);
    expect(await UserModel.countDocuments()).toBe(2);
  });

  it('deletes the account, profile and sessions together', async () => {
    const admin = await signIn('Admin', 'admin');
    const asha = await signIn('Asha', 'customer');
    await login(asha.email).expect(200);

    await admin.send('delete', `/customers/${asha.id}`).expect(200);
    expect(await UserModel.exists({ _id: asha.id })).toBeNull();
    expect(await CustomerModel.countDocuments()).toBe(0);
    expect(await SessionModel.countDocuments()).toBe(0);
    await admin.send('delete', `/customers/${asha.id}`).expect(404);
    await asha.send('get', '/customers/me').expect(404);
  });
});

describe('managing users', () => {
  it('lists users by role', async () => {
    const admin = await signIn('Admin', 'admin');
    await signIn('Sam', 'staff');
    const res = await admin.send('get', '/users?role=staff').expect(200);
    expect(res.body.data.users).toMatchObject([{ name: 'Sam', role: 'staff', isActive: true }]);
    expect(res.body.data.users[0]).not.toHaveProperty('passwordHash');
    expect(res.body.meta.total).toBe(1);
  });

  it('disables an account, ends its sessions and can enable it again', async () => {
    const admin = await signIn('Admin', 'admin');
    const sam = await signIn('Sam', 'staff');
    const session = await login(sam.email).expect(200);
    const cookie = (session.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;

    await admin.send('patch', `/users/${sam.id}`, { isActive: false }).expect(200);
    await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
    await login(sam.email).expect(403);
    await sam.send('get', '/auth/me').expect(401);

    await admin.send('patch', `/users/${sam.id}`, { isActive: true }).expect(200);
    await login(sam.email).expect(200);
  });

  it('refuses to refresh for a disabled account even if a session remains', async () => {
    const sam = await signIn('Sam', 'staff');
    const session = await login(sam.email).expect(200);
    const cookie = (session.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    await UserModel.updateOne({ _id: sam.id }, { isActive: false });
    await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
  });

  it('changes staff roles but never turns a customer into staff', async () => {
    const admin = await signIn('Admin', 'admin');
    const sam = await signIn('Sam', 'staff');
    const asha = await signIn('Asha', 'customer');
    const res = await admin.send('patch', `/users/${sam.id}`, { role: 'manager' }).expect(200);
    expect(res.body.data.user.role).toBe('manager');
    await admin.send('patch', `/users/${asha.id}`, { role: 'staff' }).expect(409);
    await admin.send('patch', `/users/${sam.id}`, { role: 'customer' }).expect(400);
    await admin.send('patch', `/users/${MISSING_ID}`, { role: 'staff' }).expect(404);
  });

  it('stops admins from changing themselves, and a demoted admin from changing anyone', async () => {
    const first = await signIn('First', 'admin');
    const second = await signIn('Second', 'admin');
    await first.send('patch', `/users/${first.id}`, { isActive: false }).expect(409);
    await first.send('patch', `/users/${second.id}`, { role: 'staff' }).expect(200);
    // The second user's access token still says "admin".
    await second.send('patch', `/users/${first.id}`, { role: 'staff' }).expect(403);
  });

  it('always keeps one active admin when two disable each other at once', async () => {
    for (let round = 0; round < 5; round++) {
      await UserModel.deleteMany({});
      const a = await signIn('Aa', 'admin');
      const b = await signIn('Bb', 'admin');
      const results = await Promise.all([
        a.send('patch', `/users/${b.id}`, { isActive: false }),
        b.send('patch', `/users/${a.id}`, { isActive: false }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(await UserModel.countDocuments({ role: 'admin', isActive: true })).toBe(1);
    }
  });
});
