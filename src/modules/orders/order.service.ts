import { randomBytes } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';
import { afterCommit, withTransaction } from '../../config/database';
import { logger } from '../../config/logger';
import { announceNewOrder, announceOrderStatus } from '../../sockets/realtime';
import { AppError } from '../../utils/app-error';
import { hashToken, isStaff, type AuthUser } from '../../utils/tokens';
import { recordActivity } from '../activity-logs/activity.service';
import { lockCart, saveCartItems } from '../cart/cart.repository';
import { buildCartView, type CartItem, type CartView } from '../cart/cart.view';
import { findCustomer } from '../customers/customer.repository';
import type { AddressInput } from '../customers/customer.schema';
import { findAvailableStock } from '../inventory/inventory.repository';
import {
  commitStock,
  releaseStock,
  reserveStock,
  returnStock,
} from '../inventory/inventory.service';
import { hasOrderMessage } from '../notifications/notification.service';
import { addNotification } from '../notifications/outbox';
import { requestRefund } from '../payments/payment.repository';
import { startRefund } from '../payments/refund.service';
import { findProductsByIds } from '../products/product.repository';
import type { OrderDocument } from './order.model';
import * as orderRepository from './order.repository';
import type { CheckoutInput, ListOrdersInput, UpdateStatusInput } from './order.schema';
import { getStockEffect, type OrderStatus } from './order.status';

const RESERVATION_MINUTES = 30;
/** Time for a payment made at the last moment to reach us before the stock is released. */
const PAYMENT_GRACE_MINUTES = 5;

const notFound = () => new AppError(404, 'Order not found');

function toOrder(order: OrderDocument, viewer: AuthUser) {
  const { shippingAddress: address } = order;
  return {
    id: order.id as string,
    orderNumber: order.orderNumber,
    customerId: order.customerId.toString(),
    status: order.status,
    items: order.items.map((item) => ({
      productId: item.productId.toString(),
      name: item.name,
      sku: item.sku,
      unitPricePaise: item.unitPricePaise,
      quantity: item.quantity,
      lineTotalPaise: item.lineTotalPaise,
    })),
    totalPaise: order.totalPaise,
    currency: order.currency,
    shippingAddress: {
      fullName: address.fullName,
      phone: address.phone,
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
    },
    statusHistory: order.statusHistory.map(({ status, at, note, actorId }) => ({
      status,
      at,
      note: note ?? null,
      ...(isStaff(viewer) && { actorId: actorId?.toString() ?? null }),
    })),
    reservationExpiresAt: order.reservationExpiresAt ?? null,
    createdAt: order.createdAt,
  };
}

export type Order = ReturnType<typeof toOrder>;

/** Random, so it does not reveal how many orders we get. Leaves out I, L, O and U. */
function createOrderNumber(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // 32 characters, so every one is equally likely
  return `CH-${Array.from(randomBytes(10), (byte) => alphabet[byte % 32]).join('')}`;
}

async function getShippingAddress(
  customerId: string,
  addressId: string,
  session: ClientSession,
): Promise<AddressInput> {
  const customer = await findCustomer(customerId, session);
  const address = customer?.addresses.find(({ _id }) => _id.equals(addressId));
  if (!address) throw new AppError(400, 'Address not found');
  const { fullName, phone, line1, line2, city, state, postalCode, country } = address;
  return { fullName, phone, line1, line2, city, state, postalCode, country };
}

/** Prices the cart from the database and stops if anything is not as the customer saw it. */
async function priceCart(
  items: CartItem[],
  expectedTotalPaise: number,
  session: ClientSession,
): Promise<CartView> {
  if (items.length === 0) throw new AppError(409, 'Your cart is empty');
  const ids = items.map(({ productId }) => productId);
  // One at a time: a transaction cannot run operations in parallel.
  const products = await findProductsByIds(ids, session);
  const stock = await findAvailableStock(ids, session);
  const cart = buildCartView(
    items,
    new Map(products.map((product) => [product.id, product])),
    stock,
  );
  if (!cart.canCheckout) {
    const errors = cart.items.flatMap(({ productId, issue }) =>
      issue ? [{ path: productId, message: issue }] : [],
    );
    throw new AppError(409, 'Some items cannot be bought', errors);
  }
  if (cart.subtotalPaise !== expectedTotalPaise) {
    throw new AppError(409, 'The total has changed. Please review your cart.', [
      { path: 'expectedTotalPaise', message: `The total is now ${cart.subtotalPaise}` },
    ]);
  }
  return cart;
}

/**
 * Creates the order, reserves its stock and empties the cart: all of it, or none of it.
 * Sending the same key again returns the first order.
 */
export async function checkout(
  customer: AuthUser,
  { addressId, expectedTotalPaise }: CheckoutInput,
  idempotencyKey: string,
): Promise<{ order: Order; isNew: boolean }> {
  const requestHash = hashToken(JSON.stringify([addressId, expectedTotalPaise]));

  return withTransaction(async (session) => {
    // Lock first: a repeated request then waits its turn and sees the finished order below.
    const cartItems = await lockCart(customer.id, session);
    const existing = await orderRepository.findOrderByKey(customer.id, idempotencyKey, session);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new AppError(422, 'This Idempotency-Key was already used for a different request');
      }
      return { order: toOrder(existing, customer), isNew: false };
    }

    const cart = await priceCart(cartItems, expectedTotalPaise, session);
    const shippingAddress = await getShippingAddress(customer.id, addressId, session);
    const orderId = new Types.ObjectId();

    // The same order for everyone, so two checkouts sharing products conflict early.
    const sorted = cartItems.toSorted((a, b) => a.productId.localeCompare(b.productId));
    for (const { productId, quantity } of sorted) {
      await reserveStock(productId, quantity, session, orderId.toString());
    }

    const order = await orderRepository.insertOrder(
      {
        _id: orderId,
        orderNumber: createOrderNumber(),
        customerId: customer.id,
        items: cart.items.map((line) => ({
          productId: line.productId,
          // canCheckout guarantees that the product exists and has a price.
          name: line.name!,
          sku: line.sku!,
          unitPricePaise: line.unitPricePaise!,
          quantity: line.quantity,
          lineTotalPaise: line.lineTotalPaise!,
        })),
        totalPaise: cart.subtotalPaise,
        shippingAddress,
        reservationExpiresAt: new Date(Date.now() + RESERVATION_MINUTES * 60_000),
        idempotencyKey,
        requestHash,
      },
      session,
    );
    await saveCartItems(customer.id, [], session);
    await recordActivity(
      {
        action: 'order.created',
        actorId: customer.id,
        targetId: order.id,
        details: { orderNumber: order.orderNumber, totalPaise: order.totalPaise },
      },
      session,
    );
    const { orderNumber, totalPaise } = order;
    afterCommit(session, () =>
      announceNewOrder({ orderId: orderId.toString(), orderNumber, totalPaise }),
    );
    return { order: toOrder(order, customer), isNew: true };
  });
}

const STOCK_EFFECTS = { commit: commitStock, release: releaseStock, return: returnStock };

/**
 * The only function that changes an order's status. Moves the stock, promises the customer
 * an email and records the activity in the same transaction. Live clients hear afterwards.
 */
async function changeStatus(
  order: OrderDocument,
  status: OrderStatus,
  { actorId = null, note = null }: { actorId?: string | null; note?: string | null },
  session: ClientSession,
): Promise<OrderDocument> {
  const effect = getStockEffect(order.status, status);
  const updated =
    effect &&
    (await orderRepository.updateOrderStatus(
      order.id,
      order.status,
      { status, at: new Date(), actorId, note },
      session,
    ));
  if (!updated) {
    throw new AppError(409, `An order that is ${order.status} cannot become ${status}`);
  }
  if (effect !== 'none') {
    for (const { productId, quantity } of order.items) {
      await STOCK_EFFECTS[effect](productId.toString(), quantity, session, order.id);
    }
  }
  if (hasOrderMessage(status)) {
    await addNotification(
      { kind: 'order-status', refId: order.id, detail: status, once: status },
      session,
    );
  }
  await recordActivity(
    {
      action: 'order.status_changed',
      actorId,
      targetId: order.id,
      details: { orderNumber: order.orderNumber, from: order.status, to: status },
    },
    session,
  );
  afterCommit(session, () =>
    announceOrderStatus(order.customerId.toString(), {
      orderId: order.id,
      orderNumber: order.orderNumber,
      status,
    }),
  );
  return updated;
}

/** For the scheduler: closes unpaid orders whose time is up and releases their stock. */
export async function expireOrders(now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - PAYMENT_GRACE_MINUTES * 60_000);
  const errors: unknown[] = [];
  for (const orderId of await orderRepository.findExpiredOrderIds(before)) {
    try {
      await withTransaction((session) => settlePayment(orderId, 'payment_failed', session));
      logger.info({ orderId }, 'Unpaid order expired');
    } catch (err) {
      // Paid, cancelled or expired by someone else a moment ago: nothing left to do.
      const order = await orderRepository.findOrder(orderId);
      if (order?.status === 'pending') errors.push(err); // one bad order must not stop the rest
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'Some orders could not be expired');
}

/**
 * For payments only: records the result of a payment that the server has verified.
 * There is deliberately no route that calls this directly.
 */
export async function settlePayment(
  orderId: string,
  result: 'confirmed' | 'payment_failed',
  session: ClientSession,
): Promise<void> {
  const order = await orderRepository.findOrder(orderId, undefined, session);
  if (!order) throw notFound();
  await changeStatus(order, result, {}, session);
}

export async function updateStatus(
  orderId: string,
  { status, note }: UpdateStatusInput,
  staff: AuthUser,
): Promise<Order> {
  return withTransaction(async (session) => {
    const order = await orderRepository.findOrder(orderId, undefined, session);
    if (!order) throw notFound();
    const updated = await changeStatus(order, status, { actorId: staff.id, note }, session);
    return toOrder(updated, staff);
  });
}

/** Cancelling a paid order also refunds it in full. */
export async function cancelOrder(
  orderId: string,
  reason: string | undefined,
  actor: AuthUser,
): Promise<Order> {
  const { order, needsRefund } = await withTransaction(async (session) => {
    const order = await orderRepository.findOrder(orderId, ownerFilter(actor), session);
    if (!order) throw notFound();
    if (actor.role === 'customer' && order.status === 'processing') {
      throw new AppError(409, 'This order is already being prepared. Please contact support.');
    }
    const updated = await changeStatus(
      order,
      'cancelled',
      { actorId: actor.id, note: reason },
      session,
    );
    // Saved with the cancellation, so a crash after this point cannot lose the refund.
    const needsRefund = await requestRefund(order.id, session);
    if (needsRefund) {
      await recordActivity(
        { action: 'payment.refund_requested', actorId: actor.id, targetId: order.id },
        session,
      );
    }
    return { order: toOrder(updated, actor), needsRefund };
  });
  if (needsRefund) startRefund(orderId);
  return order;
}

/** Customers can reach only their own orders. */
function ownerFilter(viewer: AuthUser): string | undefined {
  return isStaff(viewer) ? undefined : viewer.id;
}

export async function getOrder(orderId: string, viewer: AuthUser): Promise<Order> {
  const order = await orderRepository.findOrder(orderId, ownerFilter(viewer));
  if (!order) throw notFound();
  return toOrder(order, viewer);
}

export async function listOrders(
  { customerId: requestedCustomerId, ...search }: ListOrdersInput,
  viewer: AuthUser,
): Promise<{ orders: Order[]; total: number }> {
  const customerId = ownerFilter(viewer) ?? requestedCustomerId;
  const { orders, total } = await orderRepository.findOrders({
    ...search,
    ...(customerId && { customerId }),
  });
  return { orders: orders.map((order) => toOrder(order, viewer)), total };
}
