import { parseEnv } from '../../src/config/env';

const MONGODB_URI = 'mongodb://localhost:27017/test';

describe('parseEnv', () => {
  it('applies defaults and converts types', () => {
    expect(parseEnv({ MONGODB_URI, PORT: '8080' })).toMatchObject({
      NODE_ENV: 'development',
      PORT: 8080,
      CORS_ORIGINS: [],
    });
  });

  it('splits CORS origins', () => {
    const env = parseEnv({ MONGODB_URI, CORS_ORIGINS: 'http://a.com, https://b.com' });
    expect(env.CORS_ORIGINS).toEqual(['http://a.com', 'https://b.com']);
  });

  it.each([
    ['MONGODB_URI', {}],
    ['MONGODB_URI', { MONGODB_URI: 'postgres://localhost' }],
    ['PORT', { MONGODB_URI, PORT: 'abc' }],
    ['PORT', { MONGODB_URI, PORT: '70000' }],
    ['NODE_ENV', { MONGODB_URI, NODE_ENV: 'prod' }],
    ['CORS_ORIGINS', { MONGODB_URI, CORS_ORIGINS: 'https://a.com/' }],
    ['CORS_ORIGINS', { MONGODB_URI, CORS_ORIGINS: '*' }],
  ])('rejects invalid %s: %j', (name, source) => {
    expect(() => parseEnv(source)).toThrow(name);
  });

  it('never prints the rejected value', () => {
    expect(() => parseEnv({ MONGODB_URI: 'my-secret' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('my-secret') }),
    );
  });
});
