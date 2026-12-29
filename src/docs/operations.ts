import { z } from 'zod';
import { listActivitiesSchema } from '../modules/activity-logs/activity.schema';
import {
  monthlySalesSchema,
  summarySchema,
  topProductsSchema,
} from '../modules/analytics/analytics.schema';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../modules/auth/auth.schema';
import { addItemSchema, cartItemParamsSchema, updateItemSchema } from '../modules/cart/cart.schema';
import {
  createCategorySchema,
  updateCategorySchema,
} from '../modules/categories/category.schema';
import {
  addressParamsSchema,
  addressSchema,
  createCustomerSchema,
  defaultAddressSchema,
  updateCustomerSchema,
} from '../modules/customers/customer.schema';
import {
  adjustStockSchema,
  inventorySettingsSchema,
  productIdParamsSchema,
} from '../modules/inventory/inventory.schema';
import {
  cancelOrderSchema,
  checkoutSchema,
  idempotencyKeySchema,
  listOrdersSchema,
  updateStatusSchema,
} from '../modules/orders/order.schema';
import { verifyPaymentSchema, webhookSchema } from '../modules/payments/payment.schema';
import {
  createProductSchema,
  listProductsSchema,
  productSlugParamsSchema,
  productStatusSchema,
  updateProductSchema,
} from '../modules/products/product.schema';
import type { Role } from '../modules/users/user.model';
import {
  createStaffSchema,
  listCustomersSchema,
  listUsersSchema,
  registerSchema,
  updateUserSchema,
} from '../modules/users/user.schema';
import { idParamsSchema, paginationSchema } from '../utils/validation';
import * as entity from './entities';

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface Operation {
  method: Method;
  /** As in Express, without /api/v1. */
  path: string;
  tag: string;
  summary: string;
  description?: string;
  /** "optional": works for everyone, and shows more to staff. */
  access: 'public' | 'optional' | readonly Role[];
  params?: z.ZodType;
  query?: z.ZodType;
  headers?: z.ZodType;
  body?: z.ZodType;
  /** An example body. A test checks it against the schema. */
  example?: object;
  /** The `data` of each success status. null means that it is always null. */
  responses: Record<number, z.ZodType | null>;
  /** Adds page, limit, total and totalPages in `meta`. */
  paginated?: boolean;
  /** On top of those that follow from the fields above. See errorStatuses. */
  errors?: number[];
}

type Details = Omit<Operation, 'method' | 'path' | 'tag' | 'summary' | 'access' | 'responses'>;

const data = (shape: z.ZodRawShape) => z.strictObject(shape);
const list = z.array;
const EVERYONE: readonly Role[] = ['admin', 'manager', 'staff', 'customer'];
const STAFF: readonly Role[] = ['admin', 'manager', 'staff'];
const MANAGERS: readonly Role[] = ['admin', 'manager'];
const ADMIN: readonly Role[] = ['admin'];
const CUSTOMER: readonly Role[] = ['customer'];
const ID = '64b7f0a1c2d3e4f5a6b7c8d9';

/** Defines the operations of one tag. `ok` is the data of a 200, or a list of statuses. */
function group(tag: string, base: string, access: Operation['access']) {
  return (
    method: Method,
    path: string,
    summary: string,
    ok: z.ZodType | null | Record<number, z.ZodType | null>,
    details: Details & { access?: Operation['access'] } = {},
  ): Operation => ({
    method,
    path: base + path,
    tag,
    summary,
    access,
    responses: ok === null || ok instanceof z.ZodType ? { 200: ok } : ok,
    ...details,
  });
}

const health = group('Health', '/health', 'public');
const auth = group('Auth', '/auth', 'public');
const users = group('Users', '/users', ADMIN);
const me = group('My profile', '/customers/me', CUSTOMER);
const customers = group('Customers', '/customers', MANAGERS);
const categories = group('Categories', '/categories', MANAGERS);
const products = group('Products', '/products', MANAGERS);
const inventory = group('Inventory', '/inventory', STAFF);
const cart = group('Cart', '/cart', CUSTOMER);
const orders = group('Orders', '/orders', EVERYONE);
const payments = group('Payments', '/orders/:id/payment', CUSTOMER);
const webhooks = group('Webhooks', '/webhooks', 'public');
const analytics = group('Analytics', '/analytics', STAFF);

const login = data({ user: entity.user, accessToken: z.string() });
const cartData = data({ cart: entity.cart });
const orderData = data({ order: entity.order });
const paymentData = data({ payment: entity.payment });
const productData = data({ product: entity.product });
const addressesData = data({ addresses: list(entity.address) });
const id = { params: idParamsSchema };
const productId = { params: productIdParamsSchema };

const password = 'a-long-example-password';
const addressExample = {
  fullName: 'Asha Rao',
  phone: '+919876543210',
  line1: '1 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
};

/** Every endpoint. Tests fail when this list and the real routes differ. */
export const operations: Operation[] = [
  health('get', '', 'Can the API serve requests?', data({
    status: z.string(),
    database: z.string(),
    redis: z.enum(['up', 'down', 'disabled']),
    uptimeSeconds: z.number(),
  }), { errors: [503] }),
  health('get', '/live', 'Is the process running?', data({ status: z.string() })),

  auth('post', '/register', 'Create a customer account and log in', { 201: login }, {
    description: 'Also sets the refresh token as an HttpOnly cookie.',
    body: registerSchema,
    example: { name: 'Asha Rao', email: 'asha@example.com', password },
    errors: [409],
  }),
  auth('post', '/login', 'Log in', login, {
    description: 'Also sets the refresh token as an HttpOnly cookie. 5 failed attempts per account and IP address are allowed in 15 minutes.',
    body: loginSchema,
    example: { email: 'asha@example.com', password },
    errors: [401, 403],
  }),
  auth('post', '/refresh', 'Exchange the refresh cookie for new tokens', login, {
    description: 'Each refresh token works once. Using an old one ends that login.',
    errors: [401],
  }),
  auth('post', '/logout', 'End this login', null),
  auth('get', '/me', 'Current user', data({ user: entity.user }), { access: EVERYONE }),
  auth('post', '/forgot-password', 'Email a reset link', null, {
    description: 'Gives the same answer whether or not the email is registered.',
    body: forgotPasswordSchema,
    example: { email: 'asha@example.com' },
  }),
  auth('post', '/reset-password', 'Set a new password and end all logins', null, {
    body: resetPasswordSchema,
    example: { token: 'token-from-the-email', password },
  }),

  users('get', '', 'List users', data({ users: list(entity.userDetails) }), {
    query: listUsersSchema,
    paginated: true,
  }),
  users('post', '', 'Create a staff, manager or admin account', { 201: data({ user: entity.user }) }, {
    body: createStaffSchema,
    example: { name: 'Sam Shah', email: 'sam@example.com', password, role: 'staff' },
    errors: [409],
  }),
  users('get', '/:id', 'One user', data({ user: entity.userDetails }), { ...id, errors: [404] }),
  users('patch', '/:id', 'Change a role, or disable or enable an account', data({ user: entity.userDetails }), {
    ...id,
    body: updateUserSchema,
    example: { isActive: false },
    errors: [404, 409],
  }),

  me('get', '', 'Own profile', data({ customer: entity.customer }), { errors: [404] }),
  me('patch', '', 'Change own name or phone', data({ customer: entity.customer }), {
    body: updateCustomerSchema,
    example: { phone: '+919876543210' },
    errors: [404],
  }),
  me('post', '/addresses', 'Add an address, up to 10', { 201: addressesData }, {
    body: addressSchema,
    example: addressExample,
    errors: [404, 409],
  }),
  me('put', '/addresses/:addressId', 'Replace an address', addressesData, {
    params: addressParamsSchema,
    body: addressSchema,
    example: addressExample,
    errors: [404],
  }),
  me('delete', '/addresses/:addressId', 'Delete an address', addressesData, {
    params: addressParamsSchema,
    errors: [404],
  }),
  me('put', '/default-address', 'Choose the default address', addressesData, {
    body: defaultAddressSchema,
    example: { addressId: ID },
    errors: [404],
  }),

  customers('get', '', 'Find customers', data({ customers: list(entity.customerSummary) }), {
    query: listCustomersSchema,
    paginated: true,
  }),
  customers('post', '', 'Create a customer', { 201: data({ customer: entity.customer }) }, {
    description: 'The customer gets an email to choose a password.',
    body: createCustomerSchema,
    example: { name: 'Ravi Iyer', email: 'ravi@example.com' },
    errors: [409],
  }),
  customers('get', '/:id', 'One customer', data({ customer: entity.customer }), {
    ...id,
    errors: [404],
  }),
  customers('patch', '/:id', 'Change a name or phone', data({ customer: entity.customer }), {
    ...id,
    body: updateCustomerSchema,
    example: { name: 'Ravi K Iyer' },
    errors: [404],
  }),
  customers('delete', '/:id', 'Permanently delete a customer', null, {
    ...id,
    access: ADMIN,
    description: 'Orders stay as sales records. Not possible while an order is open.',
    errors: [404, 409],
  }),

  categories('get', '', 'Category tree', data({ categories: list(entity.categoryNode) }), {
    access: 'public',
  }),
  categories('post', '', 'Create a category', { 201: data({ category: entity.category }) }, {
    body: createCategorySchema,
    example: { name: 'Kitchen' },
    errors: [409],
  }),
  categories('get', '/:id', 'One category', data({ category: entity.category }), {
    ...id,
    access: 'public',
    errors: [404],
  }),
  categories('patch', '/:id', 'Rename or move a category', data({ category: entity.category }), {
    ...id,
    body: updateCategorySchema,
    example: { name: 'Kitchen and dining' },
    errors: [404, 409],
  }),
  categories('delete', '/:id', 'Delete a category', null, {
    ...id,
    description: 'Not possible while it has subcategories or active products.',
    errors: [404, 409],
  }),

  products('get', '', 'List and search products', data({ products: list(entity.product) }), {
    access: 'optional',
    description: 'Only staff may use a `status` other than `active`.',
    query: listProductsSchema,
    paginated: true,
    errors: [403],
  }),
  products('post', '', 'Create an inactive product with no stock', { 201: productData }, {
    body: createProductSchema,
    example: { name: 'Blue Mug', sku: 'MUG-1', pricePaise: 49_900, categoryId: ID },
    errors: [409],
  }),
  products('get', '/slug/:slug', 'One product by its slug', productData, {
    access: 'optional',
    params: productSlugParamsSchema,
    errors: [404],
  }),
  products('get', '/:id', 'One product', productData, {
    access: 'optional',
    ...id,
    errors: [404],
  }),
  products('patch', '/:id', 'Change a product', productData, {
    ...id,
    body: updateProductSchema,
    example: { pricePaise: 44_900 },
    errors: [404, 409],
  }),
  products('patch', '/:id/status', 'Activate or deactivate a product', productData, {
    ...id,
    body: productStatusSchema,
    example: { isActive: true },
    errors: [404, 409],
  }),
  products('delete', '/:id', 'Delete an inactive product', null, { ...id, errors: [404, 409] }),

  inventory('get', '/low-stock', 'Active products at or below their alert level', data({ items: list(entity.lowStockItem) }), {
    query: paginationSchema,
    paginated: true,
  }),
  inventory('get', '/:productId', 'Stock of one product', data({ inventory: entity.inventory }), {
    ...productId,
    errors: [404],
  }),
  inventory('patch', '/:productId', 'Set the low-stock alert level', data({ inventory: entity.inventory }), {
    ...productId,
    body: inventorySettingsSchema,
    example: { lowStockThreshold: 10 },
    errors: [404],
  }),
  inventory('post', '/:productId/adjustments', 'Add or remove stock', {
    201: data({ inventory: entity.inventory, movement: entity.movement }),
  }, {
    ...productId,
    description: '`quantity` is the change, not the new total. Sending a request twice applies it twice.',
    body: adjustStockSchema,
    example: { quantity: 10, reason: 'received' },
    errors: [404, 409],
  }),
  inventory('get', '/:productId/movements', 'Stock history', data({ movements: list(entity.movement) }), {
    ...productId,
    query: paginationSchema,
    paginated: true,
    errors: [404],
  }),

  cart('get', '', 'View the cart with current prices', cartData),
  cart('delete', '', 'Empty the cart', cartData),
  cart('post', '/items', 'Add a product', cartData, {
    body: addItemSchema,
    example: { productId: ID, quantity: 1 },
    errors: [404, 409],
  }),
  cart('patch', '/items/:productId', 'Set the quantity and accept the current price', cartData, {
    params: cartItemParamsSchema,
    body: updateItemSchema,
    example: { quantity: 2 },
    errors: [404, 409],
  }),
  cart('delete', '/items/:productId', 'Remove a product', cartData, {
    params: cartItemParamsSchema,
  }),

  orders('get', '', 'List orders', data({ orders: list(entity.order) }), {
    description: 'Customers see only their own orders.',
    query: listOrdersSchema,
    paginated: true,
  }),
  orders('post', '', 'Check out the cart', { 201: orderData, 200: orderData }, {
    access: CUSTOMER,
    description: 'Reserves the stock for 30 minutes. Sending the same `Idempotency-Key` again returns the first order with status 200.',
    headers: idempotencyKeySchema,
    body: checkoutSchema,
    example: { addressId: ID, expectedTotalPaise: 49_900 },
    errors: [409, 422],
  }),
  orders('get', '/:id', 'One order', orderData, { ...id, errors: [404] }),
  orders('patch', '/:id/status', 'Move an order to its next step', orderData, {
    ...id,
    access: STAFF,
    description: 'Confirmed → processing → shipped → delivered. The customer can read the `note`.',
    body: updateStatusSchema,
    example: { status: 'processing' },
    errors: [404, 409],
  }),
  orders('post', '/:id/cancel', 'Cancel an order', orderData, {
    ...id,
    access: ['admin', 'manager', 'customer'],
    description: 'A paid order is refunded in full. The customer can read the `reason`.',
    body: cancelOrderSchema,
    example: { reason: 'Ordered by mistake' },
    errors: [404, 409],
  }),

  payments('get', '', 'Payment status', paymentData, { ...id, access: EVERYONE, errors: [404] }),
  payments('post', '', 'Start or resume a payment', data({
    payment: entity.payment,
    keyId: z.string(),
    orderNumber: z.string(),
    expiresAt: z.iso.datetime().nullable(),
  }), { ...id, errors: [404, 409, 502, 503] }),
  payments('post', '/verify', "Check a payment after Razorpay's window closes", paymentData, {
    ...id,
    body: verifyPaymentSchema,
    example: {
      razorpay_payment_id: 'pay_example',
      razorpay_order_id: 'order_example',
      razorpay_signature: 'signature-from-razorpay',
    },
    errors: [404, 502, 503],
  }),
  payments('post', '/refund', 'Retry a refund that failed or is stuck', paymentData, {
    ...id,
    access: MANAGERS,
    errors: [404, 409, 502, 503],
  }),
  webhooks('post', '/razorpay', 'Receive events from Razorpay', null, {
    description: 'Only for Razorpay. The signature covers the exact bytes of the body.',
    headers: z.object({ 'x-razorpay-signature': z.string() }),
    body: webhookSchema,
    example: { event: 'payment.captured', payload: {} },
    errors: [503],
  }),

  analytics('get', '/summary', 'Orders, revenue and refunds', entity.salesSummary, {
    description: 'Days in India, both included. Default: the last 30 days. Staff see no amounts of money.',
    query: summarySchema,
  }),
  analytics('get', '/monthly-sales', 'Sales per month', entity.monthlySales, {
    description: 'Default: the last 12 months. Staff see no amounts of money.',
    query: monthlySalesSchema,
  }),
  analytics('get', '/top-products', 'Most units sold', entity.topProducts, {
    description: 'Default: the last 30 days. Staff see no amounts of money.',
    query: topProductsSchema,
  }),

  group('Activity logs', '/activity-logs', ADMIN)('get', '', 'Who did what, newest first', data({ activities: list(entity.activity) }), {
    query: listActivitiesSchema,
    paginated: true,
  }),
];

/** All error statuses that an endpoint can answer with, except 500. */
export function errorStatuses(operation: Operation): number[] {
  const { access, params, query, headers, body, errors = [] } = operation;
  return [
    ...new Set([
      ...(params || query || headers || body ? [400] : []),
      ...(access !== 'public' ? [401] : []),
      ...(Array.isArray(access) && access.length < EVERYONE.length ? [403] : []),
      ...errors,
      ...(['Health', 'Webhooks'].includes(operation.tag) ? [] : [429]),
    ]),
  ].sort((a, b) => a - b);
}

/** Finds the endpoint for a real path. "/customers/me" is preferred over "/customers/:id". */
export function findOperation(method: string, path: string): Operation | undefined {
  const parts = path.split('/');
  const isParam = (part: string) => part.startsWith(':');
  return operations
    .filter((operation) => {
      const template = operation.path.split('/');
      return (
        operation.method === method.toLowerCase() &&
        template.length === parts.length &&
        template.every((part, i) => isParam(part) || part === parts[i])
      );
    })
    .toSorted((a, b) => a.path.split('/').filter(isParam).length - b.path.split('/').filter(isParam).length)[0];
}
