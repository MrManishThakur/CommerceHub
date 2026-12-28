import express from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { authenticate, authorize } from '../../src/middleware/auth';
import { errorHandler } from '../../src/middleware/error-handler';
import { signAccessToken } from '../../src/utils/tokens';

const app = express();
app.get('/any', authenticate, (req, res) => void res.json(req.user));
app.get('/admin', authenticate, authorize('admin'), (_req, res) => void res.json({}));
app.use(errorHandler);

const get = (path: string, token: string) =>
  request(app).get(path).set('Authorization', `Bearer ${token}`);

const sign = (options: SignOptions, secret = env.JWT_SECRET, claims: object = { role: 'admin' }) =>
  jwt.sign(claims, secret, { subject: '1', issuer: 'commercehub', expiresIn: 60, ...options });

describe('authenticate', () => {
  it('accepts a valid token', async () => {
    const res = await get('/any', signAccessToken({ id: '1', role: 'staff' })).expect(200);
    expect(res.body).toEqual({ id: '1', role: 'staff' });
  });

  it.each([
    ['expired', sign({ expiresIn: -1 })],
    ['signed with another secret', sign({}, 'another-secret-with-32-characters!!')],
    ['unsigned', sign({ algorithm: 'none' }, '')],
    ['signed with another algorithm', sign({ algorithm: 'HS512' })],
    ['from another issuer', sign({ issuer: 'other' })],
    ['with an unknown role', sign({}, undefined, { role: 'root' })],
    ['malformed', 'abc'],
  ])('rejects a token that is %s', async (_name, token) => {
    const res = await get('/any', token).expect(401);
    expect(res.body.message).toBe('Invalid or expired access token');
  });

  it('rejects a missing header', async () => {
    await request(app).get('/any').expect(401);
  });
});

describe('authorize', () => {
  it.each(['manager', 'staff', 'customer'] as const)('forbids %s on an admin route', async (role) => {
    await get('/admin', signAccessToken({ id: '1', role })).expect(403);
  });

  it('allows an admin', async () => {
    await get('/admin', signAccessToken({ id: '1', role: 'admin' })).expect(200);
  });
});

describe('login rate limit', () => {
  it('blocks one account after 5 failures without blocking others', async () => {
    const api = createApp();
    // An empty password fails validation, so this needs no database.
    const login = (email: string) =>
      request(api).post('/api/v1/auth/login').send({ email, password: '' });

    for (let i = 0; i < 5; i++) await login('a@example.com').expect(400);
    const res = await login(' A@Example.com ').expect(429);
    expect(res.body).toEqual({
      success: false,
      message: 'Too many attempts. Please try again later.',
      errors: [],
    });
    await login('b@example.com').expect(400);
  });
});
