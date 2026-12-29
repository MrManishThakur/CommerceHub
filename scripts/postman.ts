import { operations, type Operation } from '../src/docs/operations';

type Token = 'adminToken' | 'customerToken';
interface Request {
  name: string;
  method: string;
  path: string;
  token?: Token;
  headers?: Record<string, string>;
  body?: object;
  /** Runs before the request. */
  before?: string[];
  /** Runs after the response. `result` is the response's data. */
  after?: string[];
}

function toItem({ name, method, path, token, headers = {}, body, before, after }: Request) {
  const [pathname, search] = path.split('?') as [string, string?];
  const event = (listen: string, exec?: string[]) =>
    exec ? [{ listen, script: { type: 'text/javascript', exec } }] : [];
  return {
    name,
    event: [...event('prerequest', before), ...event('test', after)],
    request: {
      method: method.toUpperCase(),
      auth: token
        ? { type: 'bearer', bearer: [{ key: 'token', value: `{{${token}}}`, type: 'string' }] }
        : { type: 'noauth' },
      header: [
        ...(body ? [{ key: 'Content-Type', value: 'application/json' }] : []),
        ...Object.entries(headers).map(([key, value]) => ({ key, value })),
      ],
      ...(body && {
        // Without the quotes, because the total must arrive as a number.
        body: { mode: 'raw', raw: JSON.stringify(body, null, 2).replace('"{{total}}"', '{{total}}') },
      }),
      url: {
        raw: `{{baseUrl}}${path}`,
        host: ['{{baseUrl}}'],
        path: pathname.split('/').filter(Boolean),
        ...(search && {
          query: search.split('&').map((pair) => {
            const [key, value] = pair.split('=');
            return { key, value };
          }),
        }),
        variable: [...pathname.matchAll(/:(\w+)/g)].map(([, key]) => ({ key, value: '' })),
      },
    },
  };
}

const expectStatus = (...codes: number[]) => [
  `pm.test('Status is ${codes.join(' or ')}', () => pm.expect(pm.response.code).to.be.oneOf([${codes.join(', ')}]));`,
  'const { data: result } = pm.response.json(); // Postman already uses the name "data"',
];
const save = (name: string, value: string) => `pm.collectionVariables.set('${name}', ${value});`;
const check = (title: string, code: string) => `pm.test('${title}', () => ${code});`;

const address = {
  fullName: 'Asha Rao',
  phone: '+919876543210',
  line1: '1 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
};
const checkoutRequest = {
  method: 'post',
  path: '/orders',
  token: 'customerToken',
  headers: { 'Idempotency-Key': '{{checkoutKey}}' },
  body: { addressId: '{{addressId}}', expectedTotalPaise: '{{total}}' },
} as const;

/** Run from top to bottom. Each step saves what the next ones need. */
const purchaseFlow: Request[] = [
  { name: 'Health', method: 'get', path: '/health', after: expectStatus(200) },
  {
    name: 'Log in as admin',
    method: 'post',
    path: '/auth/login',
    body: { email: '{{adminEmail}}', password: '{{adminPassword}}' },
    before: [save('run', 'Date.now().toString()')],
    after: [...expectStatus(200), save('adminToken', 'result.accessToken')],
  },
  {
    name: 'Create a category',
    method: 'post',
    path: '/categories',
    token: 'adminToken',
    body: { name: 'Kitchen {{run}}' },
    after: [...expectStatus(201), save('categoryId', 'result.category.id')],
  },
  {
    name: 'Create a product',
    method: 'post',
    path: '/products',
    token: 'adminToken',
    body: {
      name: 'Blue Mug {{run}}',
      sku: 'MUG-{{run}}',
      pricePaise: 49_900,
      categoryId: '{{categoryId}}',
    },
    after: [
      ...expectStatus(201),
      save('productId', 'result.product.id'),
      check('It starts inactive', 'pm.expect(result.product.isActive).to.eql(false)'),
    ],
  },
  {
    name: 'Activate the product',
    method: 'patch',
    path: '/products/{{productId}}/status',
    token: 'adminToken',
    body: { isActive: true },
    after: expectStatus(200),
  },
  {
    name: 'Add stock',
    method: 'post',
    path: '/inventory/{{productId}}/adjustments',
    token: 'adminToken',
    body: { quantity: 10, reason: 'received' },
    after: expectStatus(201),
  },
  {
    name: 'Register a customer',
    method: 'post',
    path: '/auth/register',
    body: {
      name: 'Asha Rao',
      email: 'asha.{{run}}@example.com',
      password: 'demo-only-{{run}}',
    },
    after: [...expectStatus(201), save('customerToken', 'result.accessToken')],
  },
  {
    name: 'A customer cannot create products (403)',
    method: 'post',
    path: '/products',
    token: 'customerToken',
    body: {},
    after: expectStatus(403),
  },
  {
    name: 'Add an address',
    method: 'post',
    path: '/customers/me/addresses',
    token: 'customerToken',
    body: address,
    after: [...expectStatus(201), save('addressId', 'result.addresses[0].id')],
  },
  {
    name: 'Find the product without a login',
    method: 'get',
    path: '/products?categoryId={{categoryId}}',
    after: [...expectStatus(200), check('It is listed', 'pm.expect(result.products).to.have.length(1)')],
  },
  {
    name: 'Add it to the cart',
    method: 'post',
    path: '/cart/items',
    token: 'customerToken',
    body: { productId: '{{productId}}', quantity: 2 },
    after: [
      ...expectStatus(200),
      save('total', 'result.cart.subtotalPaise'),
      save('checkoutKey', "pm.variables.replaceIn('{{$guid}}')"),
    ],
  },
  {
    ...checkoutRequest,
    name: 'Check out',
    after: [...expectStatus(201), save('orderId', 'result.order.id')],
  },
  {
    ...checkoutRequest,
    name: 'Check out again with the same key',
    after: [
      ...expectStatus(200),
      check(
        'It is the same order',
        "pm.expect(result.order.id).to.eql(pm.collectionVariables.get('orderId'))",
      ),
    ],
  },
  {
    name: 'Start the payment (503 without Razorpay keys)',
    method: 'post',
    path: '/orders/{{orderId}}/payment',
    token: 'customerToken',
    after: expectStatus(200, 503),
  },
  {
    name: 'Stock is reserved',
    method: 'get',
    path: '/inventory/{{productId}}',
    token: 'adminToken',
    after: [
      ...expectStatus(200),
      check(
        '8 available, 2 reserved',
        'pm.expect([result.inventory.available, result.inventory.reserved]).to.eql([8, 2])',
      ),
    ],
  },
  {
    name: 'Cancel the order',
    method: 'post',
    path: '/orders/{{orderId}}/cancel',
    token: 'customerToken',
    body: { reason: 'Only testing' },
    after: expectStatus(200),
  },
  {
    name: 'Stock is back',
    method: 'get',
    path: '/inventory/{{productId}}',
    token: 'adminToken',
    after: [
      ...expectStatus(200),
      check(
        '10 available, 0 reserved',
        'pm.expect([result.inventory.available, result.inventory.reserved]).to.eql([10, 0])',
      ),
    ],
  },
  {
    name: 'Sales summary',
    method: 'get',
    path: '/analytics/summary',
    token: 'adminToken',
    after: expectStatus(200),
  },
  {
    name: 'Activity of this order',
    method: 'get',
    path: '/activity-logs?targetId={{orderId}}',
    token: 'adminToken',
    after: [
      ...expectStatus(200),
      check(
        'Created, then cancelled',
        "pm.expect(result.activities.map((a) => a.action)).to.eql(['order.status_changed', 'order.created'])",
      ),
    ],
  },
];

function tokenFor({ access }: Operation): Token | undefined {
  if (access === 'public' || access === 'optional') return undefined;
  return access.includes('admin') ? 'adminToken' : 'customerToken';
}

/** The whole collection. Contains no passwords or tokens. */
export function buildCollection() {
  const tags = [...new Set(operations.map(({ tag }) => tag))];
  return {
    info: {
      name: 'CommerceHub API',
      description:
        'Set adminEmail and adminPassword under Variables. Then run "Purchase flow" from top to bottom: it saves tokens and IDs for the other requests.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: Object.entries({
      baseUrl: 'http://localhost:5000/api/v1',
      adminEmail: '',
      adminPassword: '',
    }).map(([key, value]) => ({ key, value })),
    item: [
      { name: 'Purchase flow', item: purchaseFlow.map(toItem) },
      ...tags.map((tag) => ({
        name: tag,
        item: operations
          .filter((operation) => operation.tag === tag)
          .map((operation) =>
            toItem({
              name: operation.summary,
              method: operation.method,
              path: operation.path,
              ...(tokenFor(operation) && { token: tokenFor(operation)! }),
              ...(operation.example && { body: operation.example }),
              ...(operation.path === '/orders' &&
                operation.method === 'post' && { headers: { 'Idempotency-Key': '{{$guid}}' } }),
            }),
          ),
      })),
    ],
  };
}
