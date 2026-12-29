import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { io, type Socket } from 'socket.io-client';
import { createApp } from '../../src/app';
import { afterCommit, withTransaction } from '../../src/config/database';
import { env } from '../../src/config/env';
import { ActivityModel } from '../../src/modules/activity-logs/activity.model';
import { CartModel } from '../../src/modules/cart/cart.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { InventoryModel } from '../../src/modules/inventory/inventory.model';
import { adjustStock } from '../../src/modules/inventory/inventory.service';
import { OrderModel } from '../../src/modules/orders/order.model';
import { cancelOrder, checkout, settlePayment } from '../../src/modules/orders/order.service';
import { ProductModel } from '../../src/modules/products/product.model';
import { UserModel, type Role } from '../../src/modules/users/user.model';
import { updateUser } from '../../src/modules/users/user.service';
import { startRealtime, stopRealtime } from '../../src/sockets/realtime';
import { createShutdown } from '../../src/utils/graceful-shutdown';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const ASHA = 'a'.repeat(24);
const RAVI = 'b'.repeat(24);
const SAM = 'c'.repeat(24); // staff
const ADMIN = 'd'.repeat(24);
const PRODUCT = 'e'.repeat(24);
const ADDRESS = 'f'.repeat(24);
const roles: Record<string, Role> = {
  [ASHA]: 'customer',
  [RAVI]: 'customer',
  [SAM]: 'staff',
  [ADMIN]: 'admin',
};

let server: Server;
let url: string;
let clients: Socket[];

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(async () => {
  await Promise.all([
    ActivityModel.deleteMany({}),
    CartModel.deleteMany({}),
    CustomerModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    OrderModel.deleteMany({}),
    ProductModel.deleteMany({}),
    UserModel.deleteMany({}),
  ]);
  await UserModel.create(
    Object.entries(roles).map(([_id, role]) => ({
      _id,
      name: role,
      email: `${_id}@example.com`,
      passwordHash: 'x',
      role,
    })),
  );
  const address = {
    _id: ADDRESS,
    fullName: 'Asha',
    phone: '+919876543210',
    line1: '1 MG Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'IN',
  };
  await CustomerModel.create([ASHA, RAVI].map((_id) => ({ _id, addresses: [address] })));
  const mug = { name: 'Mug', slug: 'mug', sku: 'MUG', pricePaise: 100, isActive: true };
  await ProductModel.create({ _id: PRODUCT, ...mug });
  await InventoryModel.create({ _id: PRODUCT, available: 20 });

  clients = [];
  server = createServer(createApp());
  startRealtime(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  for (const client of clients) client.disconnect();
  stopRealtime();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const tokenOf = (id: string, role = roles[id]!) => signAccessToken({ id, role });

function open(options: object): Socket {
  const client = io(url, { forceNew: true, reconnection: false, ...options });
  clients.push(client);
  return client;
}
/** Resolves with the client and a list of everything it receives. */
async function listen(token: string, options: object = {}) {
  const client = open({ auth: { token }, ...options });
  const events: [string, Record<string, unknown>][] = [];
  client.onAny((event, data) => events.push([event, data]));
  // Before connecting, because the server may close the connection right away.
  const closed = new Promise((resolve) => client.once('disconnect', resolve));
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve).once('connect_error', reject);
  });
  return { client, events, closed };
}
const refusal = (options: object) =>
  new Promise<string>((resolve, reject) => {
    open(options)
      .once('connect', () => reject(new Error('Was let in')))
      .once('connect_error', (err) => resolve(err.message));
  });

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for an event');
}
/** Long enough for a wrongly sent event to arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

async function placeOrder(customerId: string) {
  const items = [{ productId: PRODUCT, quantity: 1, seenPricePaise: 100 }];
  await CartModel.updateOne({ _id: customerId }, { items }, { upsert: true });
  const input = { addressId: ADDRESS, expectedTotalPaise: 100 };
  const { order } = await checkout({ id: customerId, role: 'customer' }, input, randomUUID());
  return order;
}
const pay = (orderId: string) =>
  withTransaction((session) => settlePayment(orderId, 'confirmed', session));

describe('who may connect', () => {
  it('refuses more attempts than the limit for one address', async () => {
    const original = env.RATE_LIMIT_PER_MINUTE;
    env.RATE_LIMIT_PER_MINUTE = 2;
    try {
      const websocket = { transports: ['websocket'] };
      await listen(tokenOf(ASHA), websocket);
      await listen(tokenOf(ASHA), websocket);
      expect(await refusal({ auth: { token: tokenOf(ASHA) }, ...websocket })).toBe('websocket error');
    } finally {
      env.RATE_LIMIT_PER_MINUTE = original;
    }
  });

  const expired = () =>
    jwt.sign({ role: 'admin' }, process.env.JWT_SECRET!, {
      subject: ADMIN,
      issuer: 'commercehub',
      expiresIn: -1,
    });

  it.each([
    ['no token', () => ({})],
    ['a made-up token', () => ({ auth: { token: 'abc' } })],
    ['an object as token', () => ({ auth: { token: { $ne: null } } })],
    ['an expired token', () => ({ auth: { token: expired() } })],
    ['a token in the URL', () => ({ query: { token: tokenOf(ADMIN) } })],
    ['a token of a deleted account', () => ({ auth: { token: tokenOf('9'.repeat(24), 'admin') } })],
  ])('refuses %s', async (_name, options) => {
    expect(await refusal(options())).toBe('Invalid or expired access token');
  });

  it('refuses a disabled account whose token is still valid', async () => {
    await UserModel.updateOne({ _id: SAM }, { isActive: false });
    expect(await refusal({ auth: { token: tokenOf(SAM) } })).toBe('Invalid or expired access token');
  });

  it('allows 10 connections per user', async () => {
    await Promise.all(Array.from({ length: 10 }, () => listen(tokenOf(ASHA))));
    const { closed } = await listen(tokenOf(ASHA));
    expect(await closed).toBe('io server disconnect');
    await listen(tokenOf(RAVI)); // others are unaffected
  });
});

describe('who hears what', () => {
  it.each(['websocket', 'polling'])('works over %s', async (transport) => {
    const sam = await listen(tokenOf(SAM), { transports: [transport] });
    const order = await placeOrder(ASHA);
    await until(() => sam.events.length === 1);
    const { id: orderId, orderNumber } = order;
    expect(sam.events).toEqual([['order:created', { orderId, orderNumber, totalPaise: 100 }]]);
  });

  it('customers hear only about their own orders, staff about all', async () => {
    const [asha, ravi, sam] = await Promise.all([ASHA, RAVI, SAM].map((id) => listen(tokenOf(id))));
    const first = await placeOrder(ASHA);
    const second = await placeOrder(RAVI);
    await pay(first.id);
    await cancelOrder(second.id, 'secret reason', { id: RAVI, role: 'customer' });
    await until(() => sam!.events.length === 4);
    await settle();

    const change = ({ id: orderId, orderNumber }: typeof first, status: string) => [
      'order:status',
      { orderId, orderNumber, status },
    ];
    expect(asha!.events).toEqual([change(first, 'confirmed')]);
    expect(ravi!.events).toEqual([change(second, 'cancelled')]);
    expect(sam!.events.slice(2)).toEqual([...asha!.events, ...ravi!.events]);
  });

  it('does not let a customer into the staff room, whatever they send', async () => {
    const asha = await listen(tokenOf(ASHA));
    // Signed before this account lost its staff role: the database decides, not the token.
    const formerStaff = await listen(tokenOf(RAVI, 'admin'));
    for (const { client } of [asha, formerStaff]) {
      for (const event of ['join', 'subscribe', 'room']) client.emit(event, 'staff');
    }
    const pushy = await listen('', { auth: { token: tokenOf(ASHA), room: 'staff', role: 'admin' } });

    const sam = await listen(tokenOf(SAM));
    await adjustStock(PRODUCT, { quantity: -15, reason: 'lost' }, SAM);
    await placeOrder(RAVI);
    await until(() => sam.events.length === 2);
    await settle();
    expect(sam.events[0]).toEqual([
      'stock:low',
      { productId: PRODUCT, available: 5, lowStockThreshold: 5 },
    ]);
    expect(asha.events).toEqual([]);
    expect(pushy.events).toEqual([]);
    expect(formerStaff.events).toEqual([]);
  });
});

describe('only after the commit', () => {
  it('says nothing about a change that was rolled back', async () => {
    const order = await placeOrder(ASHA);
    const sam = await listen(tokenOf(SAM));
    const failed = withTransaction(async (session) => {
      await settlePayment(order.id, 'confirmed', session);
      throw new Error('boom');
    });
    await expect(failed).rejects.toThrow('boom');
    await settle();
    expect(sam.events).toEqual([]);
  });

  it('speaks once when the transaction needed a second attempt', async () => {
    const order = await placeOrder(ASHA);
    const sam = await listen(tokenOf(SAM));
    let attempts = 0;
    await withTransaction(async (session) => {
      await settlePayment(order.id, 'confirmed', session);
      if (++attempts > 1) return;
      const conflict = new mongoose.mongo.MongoError('write conflict');
      conflict.addErrorLabel('TransientTransactionError');
      throw conflict;
    });
    await settle();
    expect(attempts).toBe(2);
    expect(sam.events).toHaveLength(1);
  });

  it('keeps the saved data when the announcement fails', async () => {
    const later = jest.fn();
    const result = await withTransaction(async (session) => {
      afterCommit(session, () => {
        throw new Error('boom');
      });
      afterCommit(session, later);
      expect(later).not.toHaveBeenCalled();
      return 'saved';
    });
    expect(result).toBe('saved');
    expect(later).toHaveBeenCalledTimes(1);
  });
});

describe('when a connection ends', () => {
  it('closes when the access token expires', async () => {
    const token = jwt.sign({ role: 'staff' }, process.env.JWT_SECRET!, {
      subject: SAM,
      issuer: 'commercehub',
      expiresIn: 2,
    });
    const { closed } = await listen(token);
    expect(await closed).toBe('io server disconnect');
    expect(await refusal({ auth: { token } })).toBe('Invalid or expired access token');
  });

  it('closes at once when an admin disables the account', async () => {
    const sam = await listen(tokenOf(SAM));
    const admin = await listen(tokenOf(ADMIN));
    await updateUser(SAM, { isActive: false }, ADMIN);
    expect(await sam.closed).toBe('io server disconnect');
    expect(admin.client.connected).toBe(true);
  });

  it.each(['websocket', 'polling'])('does not block a shutdown over %s', async (transport) => {
    const { closed } = await listen(tokenOf(SAM), { transports: [transport] });
    const exit = jest.fn();
    await createShutdown({
      server,
      closeConnections: stopRealtime,
      closeResources: async () => undefined,
      timeoutMs: 3_000,
      logger: { info: jest.fn(), error: jest.fn() },
      exit,
    })('SIGTERM');
    expect(exit.mock.calls).toEqual([[0]]);
    // Not "io server disconnect", so clients reconnect by themselves.
    expect(await closed).toMatch(/^transport/);
  });
});
