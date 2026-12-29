import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { ActivityModel } from '../../src/modules/activity-logs/activity.model';
import { CartModel } from '../../src/modules/cart/cart.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { InventoryModel, MovementModel } from '../../src/modules/inventory/inventory.model';
import { OrderModel } from '../../src/modules/orders/order.model';
import { PaymentModel, WebhookEventModel } from '../../src/modules/payments/payment.model';
import { ProductModel } from '../../src/modules/products/product.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const ASHA = 'a'.repeat(24);
const RAVI = 'b'.repeat(24);
const MANAGER = 'c'.repeat(24);
const ADDRESS_ID = 'd'.repeat(24);
const PRICE = 49_900;
const PAYMENT_ID = 'pay_test1';

/** A stand-in for Razorpay's API. Tests change these values to simulate problems. */
let provider: {
  down: boolean;
  payment: Record<string, unknown>;
  refundStatus: string;
  orders: { amount: number }[];
  refunds: { url: string; key: string; amount: number }[];
};
let productId: string;

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
afterEach(() => jest.restoreAllMocks());
beforeEach(async () => {
  await Promise.all([
    ActivityModel.deleteMany({}),
    CartModel.deleteMany({}),
    CustomerModel.deleteMany({}),
    InventoryModel.deleteMany({}),
    MovementModel.deleteMany({}),
    OrderModel.deleteMany({}),
    PaymentModel.deleteMany({}),
    ProductModel.deleteMany({}),
    WebhookEventModel.deleteMany({}),
  ]);
  await CustomerModel.create({
    _id: ASHA,
    addresses: [
      {
        _id: ADDRESS_ID,
        fullName: 'Asha Rao',
        phone: '+919876543210',
        line1: '1 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'IN',
      },
    ],
  });
  const product = await ProductModel.create({
    name: 'Mug',
    slug: 'mug',
    sku: 'MUG',
    pricePaise: PRICE,
    isActive: true,
  });
  productId = product.id;
  await InventoryModel.create({ _id: productId, available: 5 });

  provider = { down: false, payment: {}, refundStatus: 'processed', orders: [], refunds: [] };
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    if (provider.down) throw new Error('provider down');
    const url = String(input);
    const body = options?.body ? JSON.parse(options.body as string) : undefined;
    if (url.endsWith('/orders')) {
      provider.orders.push(body);
      return Response.json({ id: `order_${randomUUID()}` });
    }
    if (url.endsWith('/refund')) {
      const key = new Headers(options?.headers).get('x-refund-idempotency')!;
      provider.refunds.push({ url, key, amount: body.amount });
      return Response.json({
        id: `rfnd_${key}`,
        payment_id: PAYMENT_ID,
        amount: body.amount,
        status: provider.refundStatus,
      });
    }
    return Response.json(provider.payment);
  });
});

type Method = 'get' | 'post' | 'patch';
function send(method: Method, path: string, body?: object, id = ASHA) {
  const role = id === MANAGER ? 'manager' : 'customer';
  return request(app)
    [method](`/api/v1${path}`)
    .set('Authorization', `Bearer ${signAccessToken({ id, role })}`)
    .send(body);
}

/** Places an order for one mug and starts its payment. */
async function orderAndPay() {
  await send('post', '/cart/items', { productId }).expect(200);
  const placed = await send('post', '/orders', { addressId: ADDRESS_ID, expectedTotalPaise: PRICE })
    .set('Idempotency-Key', randomUUID())
    .expect(201);
  const orderId: string = placed.body.data.order.id;
  const started = await send('post', `/orders/${orderId}/payment`).expect(200);
  const razorpayOrderId: string = started.body.data.payment.razorpayOrderId;
  return { orderId, razorpayOrderId };
}

const paymentEntity = (razorpayOrderId: string, change: object = {}) => ({
  id: PAYMENT_ID,
  order_id: razorpayOrderId,
  amount: PRICE,
  currency: 'INR',
  status: 'captured',
  card: { last4: '1111', network: 'Visa' },
  ...change,
});

function webhook(event: string, payload: object, eventId: string = randomUUID()) {
  const body = JSON.stringify({ entity: 'event', event, payload });
  const signature = createHmac('sha256', 'test-webhook-secret').update(body).digest('hex');
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', signature)
    .set('X-Razorpay-Event-Id', eventId)
    .send(body);
}
const paymentEvent = (event: string, razorpayOrderId: string, change?: object, eventId?: string) =>
  webhook(event, { payment: { entity: paymentEntity(razorpayOrderId, change) } }, eventId);
const refundEvent = (event: string, id: string, amount = PRICE) =>
  webhook(event, {
    refund: {
      entity: {
        id,
        payment_id: PAYMENT_ID,
        amount,
        status: event === 'refund.failed' ? 'failed' : 'processed',
      },
    },
  });

function verify(
  orderId: string,
  razorpayOrderId: string,
  signedOrderId = razorpayOrderId,
  customer = ASHA,
) {
  const body = {
    razorpay_payment_id: PAYMENT_ID,
    razorpay_order_id: razorpayOrderId,
    razorpay_signature: createHmac('sha256', 'test-key-secret')
      .update(`${signedOrderId}|${PAYMENT_ID}`)
      .digest('hex'),
  };
  return send('post', `/orders/${orderId}/payment/verify`, body, customer);
}

const cancel = (orderId: string) => send('post', `/orders/${orderId}/cancel`, {});

async function state(orderId: string) {
  const [order, payment, stock] = await Promise.all([
    OrderModel.findById(orderId).lean(),
    PaymentModel.findById(orderId).lean(),
    InventoryModel.findById(productId).lean(),
  ]);
  return {
    order: order?.status,
    payment: payment?.status,
    available: stock?.available,
    reserved: stock?.reserved,
  };
}

/** Refunds are sent after the response, so wait for the result. */
async function waitForPayment(orderId: string, status: string) {
  for (let i = 0; i < 60; i++) {
    if ((await state(orderId)).payment === status) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Payment never became ${status}: ${JSON.stringify(await state(orderId))}`);
}

const UNPAID = { order: 'pending', payment: 'created', available: 4, reserved: 1 };
const PAID = { order: 'confirmed', payment: 'paid', available: 4, reserved: 0 };

describe('starting a payment', () => {
  it('uses the amount from the database and reuses the same payment', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    expect(provider.orders).toMatchObject([{ amount: PRICE, currency: 'INR' }]);

    const again = await send('post', `/orders/${orderId}/payment`, { amount: 1 }).expect(200);
    expect(again.body.data).toMatchObject({ keyId: 'rzp_test_key', payment: { razorpayOrderId } });
    expect(JSON.stringify(again.body)).not.toContain('secret');
    expect(provider.orders).toHaveLength(1);
  });

  it('gives simultaneous requests the same payment', async () => {
    const { orderId } = await orderAndPay();
    await PaymentModel.deleteMany({});
    const results = await Promise.all(
      [1, 2, 3].map(() => send('post', `/orders/${orderId}/payment`).expect(200)),
    );
    const ids = results.map((r) => r.body.data.payment.razorpayOrderId);
    expect(new Set(ids).size).toBe(1);
  });

  it("does not expose or pay another customer's order", async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    await send('post', `/orders/${orderId}/payment`, undefined, RAVI).expect(404);
    await send('get', `/orders/${orderId}/payment`, undefined, RAVI).expect(404);
    provider.payment = paymentEntity(razorpayOrderId);
    await verify(orderId, razorpayOrderId, razorpayOrderId, RAVI).expect(404);
    expect(await state(orderId)).toEqual(UNPAID);
  });

  it('refuses cancelled orders, and releases the stock of expired ones', async () => {
    const first = await orderAndPay();
    await cancel(first.orderId).expect(200);
    await send('post', `/orders/${first.orderId}/payment`).expect(409);

    const { orderId } = await orderAndPay();
    await OrderModel.updateOne({ _id: orderId }, { reservationExpiresAt: new Date(0) });
    await send('post', `/orders/${orderId}/payment`).expect(409);
    expect(await state(orderId)).toMatchObject({
      order: 'payment_failed',
      available: 5,
      reserved: 0,
    });
  });

  it('answers 502 when Razorpay is down, and can be retried', async () => {
    const { orderId } = await orderAndPay();
    await PaymentModel.deleteMany({});
    provider.down = true;
    await send('post', `/orders/${orderId}/payment`).expect(502);
    provider.down = false;
    await send('post', `/orders/${orderId}/payment`).expect(200);
  });
});

describe('verifying after checkout', () => {
  it('confirms the order when Razorpay says the money was captured', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    provider.payment = paymentEntity(razorpayOrderId);
    const res = await verify(orderId, razorpayOrderId).expect(200);
    expect(res.body.data.payment).toMatchObject({ status: 'paid', razorpayPaymentId: PAYMENT_ID });
    expect(await state(orderId)).toEqual(PAID);
  });

  it('rejects a signature made for another order', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    provider.payment = paymentEntity(razorpayOrderId);
    await verify(orderId, razorpayOrderId, 'order_cheaper').expect(400);
    expect(await state(orderId)).toEqual(UNPAID);
  });

  it.each([
    ['is only authorized', { status: 'authorized' }],
    ['is for another order', { order_id: 'order_other' }],
    ['has a smaller amount', { amount: 100 }],
    ['has another currency', { currency: 'USD' }],
  ])('does not confirm when the payment %s', async (_name, change) => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    provider.payment = paymentEntity(razorpayOrderId, change);
    await verify(orderId, razorpayOrderId).expect(200);
    expect(await state(orderId)).toEqual(UNPAID);
  });
});

describe('webhooks', () => {
  it('confirms once when the same event arrives 5 times at once', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    const id = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        paymentEvent('payment.captured', razorpayOrderId, undefined, id),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await state(orderId)).toEqual(PAID);
    expect(await MovementModel.countDocuments({ type: 'sale' })).toBe(1);
    expect(await WebhookEventModel.countDocuments()).toBe(1);
  });

  it('confirms once when the webhook and the browser return together', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    provider.payment = paymentEntity(razorpayOrderId);
    const results = await Promise.all([
      paymentEvent('payment.captured', razorpayOrderId),
      verify(orderId, razorpayOrderId),
      paymentEvent('payment.captured', razorpayOrderId),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await state(orderId)).toEqual(PAID);
    expect(await MovementModel.countDocuments({ type: 'sale' })).toBe(1);
    expect(provider.refunds).toEqual([]);
  });

  it('handles failed and captured events in either order', async () => {
    const failed = { status: 'failed', error_description: 'Card declined' };
    const first = await orderAndPay();
    await paymentEvent('payment.failed', first.razorpayOrderId, failed).expect(200);
    expect(await state(first.orderId)).toEqual(UNPAID); // the customer may try again
    const seen = await send('get', `/orders/${first.orderId}/payment`).expect(200);
    expect(seen.body.data.payment.lastFailure).toBe('Card declined');

    await paymentEvent('payment.captured', first.razorpayOrderId).expect(200);
    await paymentEvent('payment.failed', first.razorpayOrderId, failed).expect(200);
    expect(await state(first.orderId)).toEqual(PAID);
  });

  it('tries again when processing fails, instead of losing the event', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    const id = randomUUID();
    jest.spyOn(MovementModel, 'create').mockRejectedValueOnce(new Error('disk full'));
    await paymentEvent('payment.captured', razorpayOrderId, undefined, id).expect(500);
    expect(await state(orderId)).toEqual(UNPAID);
    await paymentEvent('payment.captured', razorpayOrderId, undefined, id).expect(200);
    expect(await state(orderId)).toEqual(PAID);
  });

  it('puts money that it cannot match in the activity log', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    await paymentEvent('payment.captured', razorpayOrderId, { amount: 100 }).expect(200);
    expect(await state(orderId)).toEqual(UNPAID);
    await paymentEvent('payment.captured', razorpayOrderId).expect(200);
    await paymentEvent('payment.captured', razorpayOrderId, { id: 'pay_second' }).expect(200);
    expect(await state(orderId)).toEqual(PAID);

    const problems = await ActivityModel.find({ action: 'payment.needs_attention' })
      .sort({ _id: 1 })
      .lean();
    expect(problems.map(({ targetId }) => String(targetId))).toEqual([orderId, orderId]);
    expect(problems.map(({ details }) => details)).toMatchObject([
      { amountPaise: 100, reason: 'The amount does not match the order' },
      { razorpayPaymentId: 'pay_second', reason: 'The order was already paid' },
    ]);
  });

  it('accepts and ignores payments for unknown orders', async () => {
    await paymentEvent('payment.captured', 'order_unknown').expect(200);
    await refundEvent('refund.processed', 'rfnd_unknown').expect(200);
  });

  it('stores no card details', async () => {
    const { razorpayOrderId } = await orderAndPay();
    await paymentEvent('payment.captured', razorpayOrderId).expect(200);
    const saved = JSON.stringify([
      await PaymentModel.find().lean(),
      await WebhookEventModel.find().lean(),
    ]);
    expect(saved).not.toMatch(/1111|Visa|card/i);
  });
});

describe('late payments', () => {
  it('confirms a late payment while the order still holds its stock', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    await OrderModel.updateOne({ _id: orderId }, { reservationExpiresAt: new Date(0) });
    await paymentEvent('payment.captured', razorpayOrderId).expect(200);
    expect(await state(orderId)).toEqual(PAID);
  });

  it('refunds a payment that arrives after the order was cancelled', async () => {
    const { orderId, razorpayOrderId } = await orderAndPay();
    await cancel(orderId).expect(200);
    await paymentEvent('payment.captured', razorpayOrderId).expect(200);
    await waitForPayment(orderId, 'refunded');
    expect(provider.refunds).toMatchObject([{ amount: PRICE, key: `refund-${orderId}-1` }]);
    expect(await state(orderId)).toMatchObject({ order: 'cancelled', available: 5, reserved: 0 });
  });

  it('always ends refunded when cancelling and paying at the same moment', async () => {
    for (let round = 0; round < 5; round++) {
      const { orderId, razorpayOrderId } = await orderAndPay();
      const [cancelled, paid] = await Promise.all([
        cancel(orderId),
        paymentEvent('payment.captured', razorpayOrderId),
      ]);
      expect([cancelled.status, paid.status]).toEqual([200, 200]);
      await waitForPayment(orderId, 'refunded');
      expect(await state(orderId)).toMatchObject({ order: 'cancelled', available: 5, reserved: 0 });
    }
    expect(provider.refunds).toHaveLength(5);
  });
});

describe('refunds', () => {
  async function paidOrder() {
    const order = await orderAndPay();
    await paymentEvent('payment.captured', order.razorpayOrderId).expect(200);
    return order;
  }
  const retry = (orderId: string) =>
    send('post', `/orders/${orderId}/payment/refund`, undefined, MANAGER);

  it('refunds a paid order when it is cancelled', async () => {
    const { orderId } = await paidOrder();
    await cancel(orderId).expect(200);
    await waitForPayment(orderId, 'refunded');
    expect(await state(orderId)).toMatchObject({ order: 'cancelled', available: 5 });
    await retry(orderId).expect(409); // nothing left to refund
    expect(provider.refunds).toHaveLength(1);
  });

  it('keeps the refund pending when Razorpay is down, and a manager can retry', async () => {
    const { orderId } = await paidOrder();
    provider.down = true;
    await cancel(orderId).expect(200);
    await retry(orderId).expect(502);
    expect((await state(orderId)).payment).toBe('refund_pending');

    provider.down = false;
    const res = await retry(orderId).expect(200);
    expect(res.body.data.payment.status).toBe('refunded');
    // Nothing had failed for certain, so the key is unchanged and cannot refund twice.
    expect(provider.refunds.map((r) => r.key)).toEqual([`refund-${orderId}-1`]);
  });

  it('follows refund webhooks, and uses a new key only after a real failure', async () => {
    const { orderId } = await paidOrder();
    provider.refundStatus = 'pending';
    await cancel(orderId).expect(200);
    while (!(await PaymentModel.exists({ _id: orderId, razorpayRefundId: { $ne: null } }))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    await refundEvent('refund.failed', `rfnd_refund-${orderId}-1`).expect(200);
    expect((await state(orderId)).payment).toBe('refund_failed');

    await retry(orderId).expect(200);
    expect(provider.refunds.map((r) => r.key)).toEqual([
      `refund-${orderId}-1`,
      `refund-${orderId}-2`,
    ]);
    await refundEvent('refund.processed', `rfnd_refund-${orderId}-2`).expect(200);
    await refundEvent('refund.failed', `rfnd_refund-${orderId}-1`).expect(200); // old and late
    expect((await state(orderId)).payment).toBe('refunded');
  });

  it('ignores partial refunds made in the dashboard', async () => {
    const { orderId } = await paidOrder();
    await refundEvent('refund.processed', 'rfnd_manual', 100).expect(200);
    expect(await state(orderId)).toEqual(PAID);
  });
});
