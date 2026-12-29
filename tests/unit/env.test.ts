import { parseEnv } from '../../src/config/env';

const MONGODB_URI = 'mongodb://localhost:27017/test';
const base = { MONGODB_URI, JWT_SECRET: 'x'.repeat(32), SMTP_URL: 'smtp://localhost:1025' };
const razorpay = {
  RAZORPAY_KEY_ID: 'rzp_test_abc',
  RAZORPAY_KEY_SECRET: 'secret',
  RAZORPAY_WEBHOOK_SECRET: 'x'.repeat(16),
};

describe('parseEnv', () => {
  it('applies defaults and converts types', () => {
    expect(parseEnv({ ...base, PORT: '8080' })).toMatchObject({
      NODE_ENV: 'development',
      PORT: 8080,
      CORS_ORIGINS: [],
      RUN_WORKER: true,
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
    ['REDIS_URL', { ...base, REDIS_URL: 'http://localhost:6379' }],
    ['RUN_WORKER', { ...base, RUN_WORKER: 'maybe' }],
    ['PORT', { ...base, PORT: 'abc' }],
    ['PORT', { ...base, PORT: '70000' }],
    ['NODE_ENV', { ...base, NODE_ENV: 'prod' }],
    ['CORS_ORIGINS', { ...base, CORS_ORIGINS: 'https://a.com/' }],
    ['CORS_ORIGINS', { ...base, CORS_ORIGINS: '*' }],
    ['RAZORPAY_KEY_ID', { ...base, ...razorpay, RAZORPAY_KEY_ID: 'rzp_live_abc' }],
    ['RAZORPAY_KEY_ID', { ...base, ...razorpay, RAZORPAY_KEY_SECRET: '' }],
  ])('rejects invalid %s: %j', (name, source) => {
    expect(() => parseEnv(source)).toThrow(name);
  });

  it('accepts all Razorpay settings, or empty ones', () => {
    expect(parseEnv({ ...base, ...razorpay })).toMatchObject(razorpay);
    const empty = { RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '' };
    expect(parseEnv({ ...base, ...empty }).RAZORPAY_KEY_ID).toBeUndefined();
  });

  it('never prints the rejected value', () => {
    expect(() => parseEnv({ ...base, JWT_SECRET: 'my-secret' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('my-secret') }),
    );
  });
});
