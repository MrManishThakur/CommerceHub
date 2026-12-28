import { parseEnv } from '../../src/config/env';

const MONGODB_URI = 'mongodb://localhost:27017/test';
const base = { MONGODB_URI, JWT_SECRET: 'x'.repeat(32), SMTP_URL: 'smtp://localhost:1025' };

describe('parseEnv', () => {
  it('applies defaults and converts types', () => {
    expect(parseEnv({ ...base, PORT: '8080' })).toMatchObject({
      NODE_ENV: 'development',
      PORT: 8080,
      CORS_ORIGINS: [],
    });
  });

  it('splits CORS origins', () => {
    const env = parseEnv({ ...base, CORS_ORIGINS: 'http://a.com, https://b.com' });
    expect(env.CORS_ORIGINS).toEqual(['http://a.com', 'https://b.com']);
  });

  it.each([
    ['MONGODB_URI', { ...base, MONGODB_URI: undefined }],
    ['MONGODB_URI', { ...base, MONGODB_URI: 'postgres://localhost' }],
    ['JWT_SECRET', { ...base, JWT_SECRET: 'too-short' }],
    ['SMTP_URL', { ...base, SMTP_URL: 'http://localhost' }],
    ['PORT', { ...base, PORT: 'abc' }],
    ['PORT', { ...base, PORT: '70000' }],
    ['NODE_ENV', { ...base, NODE_ENV: 'prod' }],
    ['CORS_ORIGINS', { ...base, CORS_ORIGINS: 'https://a.com/' }],
    ['CORS_ORIGINS', { ...base, CORS_ORIGINS: '*' }],
  ])('rejects invalid %s: %j', (name, source) => {
    expect(() => parseEnv(source)).toThrow(name);
  });

  it('never prints the rejected value', () => {
    expect(() => parseEnv({ ...base, JWT_SECRET: 'my-secret' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('my-secret') }),
    );
  });
});
