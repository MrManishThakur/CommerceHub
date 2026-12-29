import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { createApp } from '../../src/app';
import { sendEmail } from '../../src/config/mailer';
import { PasswordResetModel } from '../../src/modules/auth/password-reset.model';
import { SessionModel } from '../../src/modules/auth/session.model';
import { UserModel } from '../../src/modules/users/user.model';
import { seedAdmin } from '../../src/modules/users/user.service';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

jest.mock('../../src/config/mailer', () => ({ sendEmail: jest.fn() }));
const sendEmailMock = jest.mocked(sendEmail);

const AUTH = '/api/v1/auth';
const alice = { name: 'Alice', email: 'alice@example.com', password: 'alice-password-1' };
const { name: _name, ...credentials } = alice;
let app: Express;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  app = createApp(); // new rate-limit counters
  sendEmailMock.mockReset().mockResolvedValue(undefined);
  await Promise.all([
    UserModel.deleteMany({}),
    SessionModel.deleteMany({}),
    PasswordResetModel.deleteMany({}),
  ]);
});

const post = (path: string, body?: object) => request(app).post(`${AUTH}${path}`).send(body);
const refresh = (cookie: string) => post('/refresh').set('Cookie', cookie);
const bearer = (res: Response) => `Bearer ${res.body.data.accessToken}`;

function setCookie(res: Response): string {
  return (res.headers['set-cookie'] as unknown as string[])[0]!;
}
/** The "name=value" part, as a browser would send it back. */
const cookieOf = (res: Response) => setCookie(res).split(';')[0]!;

describe('register', () => {
  it('creates a customer and logs in without exposing secrets', async () => {
    const res = await post('/register', { ...alice, email: ' Alice@Example.com ' }).expect(201);
    expect(res.body.data).toEqual({
      user: { id: expect.any(String), name: 'Alice', email: alice.email, role: 'customer' },
      accessToken: expect.any(String),
    });
    expect(setCookie(res)).toMatch(/HttpOnly/);
    expect(setCookie(res)).toMatch(/SameSite=Strict/);

    const secret = cookieOf(res).split('.')[1]!;
    expect(JSON.stringify(await SessionModel.find().lean())).not.toContain(secret);
  });

  it('refuses a chosen role', async () => {
    await post('/register', { ...alice, role: 'admin' }).expect(400);
    expect(await UserModel.countDocuments()).toBe(0);
  });

  it('lets only one of several simultaneous requests use an email', async () => {
    const results = await Promise.all([1, 2, 3].map(() => post('/register', alice)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });
});

describe('login and current user', () => {
  beforeEach(() => post('/register', alice).expect(201));

  it('logs in and returns the current user', async () => {
    const res = await post('/login', credentials).expect(200);
    const me = await request(app).get(`${AUTH}/me`).set('Authorization', bearer(res)).expect(200);
    expect(me.body.data.user.email).toBe(alice.email);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await post('/login', { ...credentials, password: 'wrong' }).expect(401);
    const unknown = await post('/login', { ...credentials, email: 'x@example.com' }).expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('rejects a query object instead of an email', async () => {
    await post('/login', { email: { $ne: null }, password: alice.password }).expect(400);
  });

  it('rejects the token of a deleted account', async () => {
    const res = await post('/login', credentials);
    await UserModel.deleteMany({});
    await request(app).get(`${AUTH}/me`).set('Authorization', bearer(res)).expect(401);
  });
});

describe('refresh and logout', () => {
  let cookie: string;
  beforeEach(async () => {
    cookie = cookieOf(await post('/register', alice).expect(201));
  });

  it('replaces the refresh token', async () => {
    const res = await refresh(cookie).expect(200);
    expect(cookieOf(res)).not.toBe(cookie);
    await refresh(cookieOf(res)).expect(200);
  });

  it('revokes the session when an old token is reused', async () => {
    const next = cookieOf(await refresh(cookie).expect(200));
    await refresh(cookie).expect(401);
    await refresh(next).expect(401); // the newest token is dead too
  });

  it('does not affect other logins when one is revoked', async () => {
    const other = cookieOf(await post('/login', credentials).expect(200));
    await refresh(cookie).expect(200);
    await refresh(cookie).expect(401);
    await refresh(other).expect(200);
  });

  it('accepts a token once when it is sent many times at once', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => refresh(cookie)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await SessionModel.countDocuments()).toBe(0);
  });

  it('rejects an expired session that MongoDB has not deleted yet', async () => {
    await SessionModel.updateMany({}, { expiresAt: new Date(Date.now() - 1_000) });
    await refresh(cookie).expect(401);
  });

  it('keeps the original expiry when refreshing', async () => {
    const before = await SessionModel.findOne().lean();
    await refresh(cookie).expect(200);
    const after = await SessionModel.findOne().lean();
    expect(after?.expiresAt).toEqual(before?.expiresAt);
  });

  it.each(['', 'refreshToken=abc', 'refreshToken=a.b.c', 'refreshToken=j:{"a":1}'])(
    'rejects the cookie "%s"',
    async (bad) => {
      await refresh(bad).expect(401);
    },
  );

  it('ends the session on logout', async () => {
    const res = await post('/logout').set('Cookie', cookie).expect(200);
    expect(setCookie(res)).toMatch(/^refreshToken=;/);
    await refresh(cookie).expect(401);
  });
});

describe('password reset', () => {
  const newPassword = 'a-new-password-2';
  let cookie: string;
  beforeEach(async () => {
    cookie = cookieOf(await post('/register', alice).expect(201));
  });

  /** The email is sent after the response, so wait for it. */
  async function requestToken(): Promise<string> {
    const sent = new Promise<string>((resolve) => {
      sendEmailMock.mockImplementationOnce(async ({ text }) =>
        resolve(/token=([\w-]+)/.exec(text)![1]!),
      );
    });
    await post('/forgot-password', { email: alice.email }).expect(200);
    return sent;
  }

  it('changes the password once and ends every session', async () => {
    const token = await requestToken();
    expect(JSON.stringify(await PasswordResetModel.find().lean())).not.toContain(token);

    await post('/reset-password', { token, password: newPassword }).expect(200);
    await refresh(cookie).expect(401);
    await post('/login', credentials).expect(401);
    await post('/login', { email: alice.email, password: newPassword }).expect(200);
    await post('/reset-password', { token, password: 'another-password-3' }).expect(400);
  });

  it('cancels the old link when a new one is requested', async () => {
    const first = await requestToken();
    const second = await requestToken();
    await post('/reset-password', { token: first, password: newPassword }).expect(400);
    await post('/reset-password', { token: second, password: newPassword }).expect(200);
  });

  it('rejects an expired token and changes nothing', async () => {
    const token = await requestToken();
    await PasswordResetModel.updateMany({}, { expiresAt: new Date(Date.now() - 1_000) });
    await post('/reset-password', { token, password: newPassword }).expect(400);
    await post('/login', credentials).expect(200);
  });

  it('answers the same for unknown emails and failed deliveries', async () => {
    const unknown = await post('/forgot-password', { email: 'x@example.com' }).expect(200);
    sendEmailMock.mockRejectedValueOnce(new Error('SMTP down'));
    const failed = await post('/forgot-password', { email: alice.email }).expect(200);
    expect(failed.body).toEqual(unknown.body);
  });
});

describe('staff accounts', () => {
  const bob = { name: 'Bob', email: 'bob@example.com', password: 'bob-password-123', role: 'staff' };
  const createAs = (role: 'admin' | 'manager' | 'staff' | 'customer', body: object) =>
    request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${signAccessToken({ id: 'a'.repeat(24), role })}`)
      .send(body);

  it('lets an admin create staff', async () => {
    const res = await createAs('admin', bob).expect(201);
    expect(res.body.data.user).toMatchObject({ email: bob.email, role: 'staff' });
  });

  it.each(['manager', 'staff', 'customer'] as const)('forbids %s', async (role) => {
    await createAs(role, bob).expect(403);
    expect(await UserModel.countDocuments()).toBe(0);
  });

  it('requires a token', async () => {
    await request(app).post('/api/v1/users').send(bob).expect(401);
  });

  it('seeds only the first admin', async () => {
    expect(await seedAdmin(alice)).toBe('created');
    expect(await seedAdmin({ ...alice, email: 'second@example.com' })).toBe('exists');
    expect(await UserModel.countDocuments({ role: 'admin' })).toBe(1);
  });
});
