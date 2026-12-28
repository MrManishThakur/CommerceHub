import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import {
  createRazorpayOrder,
  createRazorpayRefund,
  fetchRazorpayPayment,
  isCheckoutSignatureValid,
} from '../../src/modules/payments/razorpay.client';
import { signAccessToken } from '../../src/utils/tokens';

const app = createApp();
const ID = 'a'.repeat(24);
type Role = 'admin' | 'manager' | 'staff' | 'customer';
const as = (role: Role) => `Bearer ${signAccessToken({ id: ID, role })}`;
const hmac = (text: string, secret: string) =>
  createHmac('sha256', secret).update(text).digest('hex');

afterEach(() => jest.restoreAllMocks());

describe('payment permissions', () => {
  it.each([
    ['', ['admin', 'manager', 'staff']],
    ['/verify', ['admin', 'manager', 'staff']],
    ['/refund', ['staff', 'customer']],
  ] as [string, Role[]][])('post /payment%s is forbidden for %j', async (path, roles) => {
    const url = `/api/v1/orders/${ID}/payment${path}`;
    await request(app).post(url).expect(401);
    for (const role of roles) {
      await request(app).post(url).set('Authorization', as(role)).expect(403);
    }
  });
});

describe('webhook signature', () => {
  // An event we do not use, so a valid request needs no database.
  const body = '{ "event":"invoice.paid",  "payload":{} }';
  const send = (text: string, signature?: string) => {
    const req = request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json');
    if (signature !== undefined) req.set('X-Razorpay-Signature', signature);
    return req.send(text);
  };
  const valid = hmac(body, 'test-webhook-secret');

  it('accepts the exact bytes that were signed', async () => {
    await send(body, valid).expect(200);
  });

  it.each([
    ['missing', body, undefined],
    ['empty', body, ''],
    ['wrong', body, 'a'.repeat(64)],
    ['made with another secret', body, hmac(body, 'test-key-secret')],
    ['for a changed body', body.replace('paid', 'PAID'), valid],
    ['for the same JSON with other spacing', JSON.stringify(JSON.parse(body)), valid],
  ])('rejects a signature that is %s', async (_name, text, signature) => {
    await send(text, signature).expect(400);
  });

  it('answers 503 when payments are not configured', async () => {
    jest.replaceProperty(env, 'RAZORPAY_WEBHOOK_SECRET', undefined);
    await send(body, valid).expect(503);
  });
});

it('ties a checkout signature to one order and one payment', () => {
  const signature = hmac('order_1|pay_1', 'test-key-secret');
  expect(isCheckoutSignatureValid('order_1', 'pay_1', signature)).toBe(true);
  expect(isCheckoutSignatureValid('order_2', 'pay_1', signature)).toBe(false);
  expect(isCheckoutSignatureValid('order_1', 'pay_2', signature)).toBe(false);
});

describe('Razorpay requests', () => {
  const reply = (status: number, body: unknown) =>
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it('creates an order with the documented fields', async () => {
    const fetchMock = reply(200, { id: 'order_1' });
    const order = { orderId: ID, amountPaise: 49_900, currency: 'INR', receipt: 'CH-1' };
    expect(await createRazorpayOrder(order)).toBe('order_1');

    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect(options).toMatchObject({
      method: 'POST',
      headers: { Authorization: `Basic ${btoa('rzp_test_key:test-key-secret')}` },
    });
    expect(JSON.parse(options!.body as string)).toEqual({
      amount: 49_900,
      currency: 'INR',
      receipt: 'CH-1',
      notes: { orderId: ID },
    });
  });

  it('sends an idempotency key with a refund', async () => {
    const refund = { id: 'rfnd_1', payment_id: 'pay_1', amount: 100, status: 'processed' };
    const fetchMock = reply(200, refund);
    expect(await createRazorpayRefund('pay_1', 100, 'refund-key-1')).toEqual(refund);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_1/refund');
    expect(options?.headers).toMatchObject({ 'X-Refund-Idempotency': 'refund-key-1' });
  });

  it.each([
    ['an error', () => reply(400, { error: { description: 'secret detail' } })],
    ['an unexpected answer', () => reply(200, { hello: 'world' })],
    ['no connection', () => jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'))],
  ])('hides the details of %s', async (_name, mock) => {
    mock();
    await expect(fetchRazorpayPayment('pay_1')).rejects.toMatchObject({
      statusCode: 502,
      message: 'The payment provider is not responding. Please try again.',
    });
  });
});
