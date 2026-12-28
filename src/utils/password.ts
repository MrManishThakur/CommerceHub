import { argon2, randomBytes, timingSafeEqual, type Argon2Parameters } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

// OWASP's recommended minimum for Argon2id: 19 MiB of memory, 2 passes, 1 thread.
const MEMORY_KIB = 19_456;
const PASSES = 2;
const PARALLELISM = 1;
const KEY_LENGTH = 32;

const HASH_FORMAT =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

const encode = (buffer: Buffer) => buffer.toString('base64').replace(/=+$/, '');

function derive(params: Argon2Parameters): Promise<Buffer> {
  return argon2Async('argon2id', params);
}

/** The settings are stored inside the hash, so raising them later keeps old hashes valid. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive({
    message: password,
    nonce: salt,
    memory: MEMORY_KIB,
    passes: PASSES,
    parallelism: PARALLELISM,
    tagLength: KEY_LENGTH,
  });
  return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${encode(salt)}$${encode(key)}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [, memory, passes, parallelism, salt, key] = HASH_FORMAT.exec(hash) ?? [];
  if (!salt || !key) throw new Error('Unsupported password hash format');

  const expected = Buffer.from(key, 'base64');
  const actual = await derive({
    message: password,
    nonce: Buffer.from(salt, 'base64'),
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    tagLength: expected.length,
  });
  return timingSafeEqual(actual, expected);
}
