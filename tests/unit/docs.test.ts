import { readFileSync } from 'node:fs';
import type { Express, Router as RouterType } from 'express';
import request from 'supertest';
import { z } from 'zod';
import { errorStatuses, findOperation, operations, type Operation } from '../../src/docs/operations';
import { ROLES } from '../../src/modules/users/user.model';
import { signAccessToken } from '../../src/utils/tokens';
import { buildCollection } from '../../scripts/postman';

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
}

/** Express does not keep the path a router was mounted at, so remember it while they load. */
const mounts = new Map<unknown, string>();
let app: Express;

beforeAll(() => {
  const { Router } = jest.requireActual<typeof import('express')>('express');
  const prototype = (Router as unknown as { prototype: RouterType }).prototype;
  const use = prototype.use;
  prototype.use = function (this: RouterType, ...args: unknown[]) {
    const [path, ...handlers] = args.flat();
    if (typeof path === 'string') for (const handler of handlers) mounts.set(handler, path);
    return Reflect.apply(use, this, args);
  } as typeof use;
  const { createApp } =
    jest.requireActual<typeof import('../../src/app')>('../../src/app');
  app = createApp();
  prototype.use = use;
});

/** Every "METHOD /path" that Express really serves. */
function listRoutes(stack: Layer[], base = ''): string[] {
  return stack.flatMap(({ route, handle }) => {
    if (route) {
      const path = `${base}${route.path === '/' ? '' : route.path}`;
      return Object.keys(route.methods).map((method) => `${method} ${path}`);
    }
    if (!handle.stack) return [];
    const mount = mounts.get(handle);
    if (mount === undefined) throw new Error('A router without a known path');
    return listRoutes(handle.stack, base + mount);
  });
}

it('documents exactly the routes that exist', () => {
  const real = listRoutes((app.router as unknown as { stack: Layer[] }).stack)
    .filter((route) => route.includes(' /api/v1'))
    .map((route) => route.replace('/api/v1', ''));
  const documented = operations.map(({ method, path }) => `${method} ${path}`);
  expect(real.length).toBeGreaterThan(50);
  expect(documented.toSorted()).toEqual(real.toSorted());
});

const ID = 'a'.repeat(24);
const call = ({ method, path }: Operation, role?: (typeof ROLES)[number]) => {
  const req = request(app)[method](`/api/v1${path.replace(/:\w+/g, ID)}`);
  return role ? req.set('Authorization', `Bearer ${signAccessToken({ id: ID, role })}`) : req;
};
const restricted = operations.filter(({ access }) => Array.isArray(access));

it.each(restricted.map((operation) => [`${operation.method} ${operation.path}`, operation] as const))(
  '%s refuses guests and other roles',
  async (_name, operation) => {
    await call(operation).expect(401);
    for (const role of ROLES.filter((role) => !operation.access.includes(role))) {
      await call(operation, role).expect(403);
    }
  },
);

it('has an example that is valid for every body', () => {
  for (const { method, path, body, example } of operations) {
    expect({ [`${method} ${path}`]: Boolean(body) }).toEqual({ [`${method} ${path}`]: Boolean(example) });
    if (body) expect(z.safeParse(body, example).error?.message).toBeUndefined();
  }
});

it('prefers the exact path over a parameter', () => {
  expect(findOperation('GET', '/customers/me')?.summary).toBe('Own profile');
  expect(findOperation('GET', '/inventory/low-stock')?.query).toBeDefined();
  expect(findOperation('GET', `/customers/${ID}`)?.summary).toBe('One customer');
  expect(findOperation('GET', '/nope')).toBeUndefined();
});

describe('the published document', () => {
  it('is served, complete and has no broken references', async () => {
    const { body } = await request(app).get('/api-docs/openapi.json').expect(200);
    const count = Object.values(body.paths as Record<string, object>).flatMap(Object.keys).length;
    expect(count).toBe(operations.length);

    const references = [...JSON.stringify(body).matchAll(/"\$ref":"([^"]+)"/g)].map(([, ref]) => ref!);
    expect(new Set(references).size).toBeGreaterThan(10);
    for (const reference of references) {
      const name = /^#\/components\/schemas\/(\w+)$/.exec(reference)?.[1];
      expect(Object.keys(body.components.schemas)).toContain(name);
    }
  });

  it('describes parameters, roles and errors', async () => {
    const { body } = await request(app).get('/api-docs/openapi.json');
    const checkout = body.paths['/orders'].post;
    expect(checkout.parameters).toEqual([
      expect.objectContaining({ name: 'idempotency-key', in: 'header', required: true }),
    ]);
    expect(checkout.description).toContain('For: customer.');
    expect(Object.keys(checkout.responses)).toEqual(
      ['200', '201', '400', '401', '403', '409', '422', '429'],
    );
    expect(body.paths['/products/{id}'].get.parameters[0]).toMatchObject({ name: 'id', in: 'path' });
    expect(body.paths['/analytics/summary'].get.parameters[0].schema).toEqual({
      type: 'string',
      format: 'date',
    });
  });

  it('is shown as a page', async () => {
    const page = await request(app).get('/api-docs/').expect(200);
    expect(page.text).toContain('swagger-ui');
  });
});

it('keeps the Postman collection up to date (npm run build:postman)', () => {
  const file = readFileSync('docs/postman/CommerceHub.postman_collection.json', 'utf8');
  expect(JSON.parse(file)).toEqual(JSON.parse(JSON.stringify(buildCollection())));
  const secrets = buildCollection().variable.filter(({ key }) => key !== 'baseUrl');
  expect(secrets.every(({ value }) => value === '')).toBe(true);
});

it('lists a 429 for everything except health checks and webhooks', () => {
  const without = operations.filter((operation) => !errorStatuses(operation).includes(429));
  expect(without.map(({ path }) => path)).toEqual(['/health', '/health/live', '/webhooks/razorpay']);
});
