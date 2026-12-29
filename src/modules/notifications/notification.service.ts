import { env } from '../../config/env';
import { sendEmail } from '../../config/mailer';
import { formatIndiaDate, getIndiaDayRange } from '../../utils/india-time';
import { formatRupees } from '../../utils/money';
import { findTopProducts, sumPaidOrders } from '../analytics/analytics.repository';
import { findCartItems } from '../cart/cart.repository';
import { findInventory } from '../inventory/inventory.repository';
import { findOrder } from '../orders/order.repository';
import { findProductById, findProductsByIds } from '../products/product.repository';
import { findActiveEmailsByRole, findUserById } from '../users/user.repository';
import type { NotificationDocument } from './notification.model';
import { claimNotification, finishNotification, unlockNotification } from './outbox';

interface Message {
  to: string | string[];
  subject: string;
  text: string;
}

const ORDER_MESSAGES: Record<string, { subject: string; text: string }> = {
  confirmed: { subject: 'is confirmed', text: 'We received your payment. Thank you!' },
  shipped: { subject: 'has shipped', text: 'Your order is on its way.' },
  delivered: { subject: 'was delivered', text: 'Your order was delivered. Enjoy!' },
  cancelled: {
    subject: 'was cancelled',
    text: 'Your order was cancelled. If you already paid, we will refund the full amount.',
  },
  payment_failed: {
    subject: 'has expired',
    text: 'We did not receive your payment in time, so the order was closed. You can order again at any time.',
  },
};

/** True for statuses that the customer should hear about. */
export function hasOrderMessage(status: string): boolean {
  return Object.hasOwn(ORDER_MESSAGES, status);
}

async function buildOrderMessage(orderId: string, status: string): Promise<Message | null> {
  const order = await findOrder(orderId);
  const user = order && (await findUserById(order.customerId.toString()));
  const message = ORDER_MESSAGES[status];
  if (!order || !user || !message) return null; // for example, the customer was deleted
  const lines = order.items.map(
    ({ name, quantity, lineTotalPaise }) => `- ${quantity} x ${name}: ${formatRupees(lineTotalPaise)}`,
  );
  return {
    to: user.email,
    subject: `Your order ${order.orderNumber} ${message.subject}`,
    text: `Hello ${user.name},\n\n${message.text}\n\n${lines.join('\n')}\n\nTotal: ${formatRupees(order.totalPaise)}`,
  };
}

async function buildLowStockMessage(productId: string): Promise<Message | null> {
  const [product, inventory] = await Promise.all([
    findProductById(productId),
    findInventory(productId),
  ]);
  if (!product?.isActive || !inventory) return null;
  if (inventory.available > inventory.lowStockThreshold) return null; // already restocked
  return {
    to: await findActiveEmailsByRole(['admin', 'manager']),
    subject: `Low stock: ${product.name}`,
    text: `${product.name} (${product.sku}) has ${inventory.available} left. The alert level is ${inventory.lowStockThreshold}.`,
  };
}

async function buildCartReminder(customerId: string): Promise<Message | null> {
  const [user, items] = await Promise.all([findUserById(customerId), findCartItems(customerId)]);
  if (!user?.isActive) return null;
  const products = await findProductsByIds(items.map(({ productId }) => productId));
  const names = products.filter(({ isActive }) => isActive).map(({ name }) => `- ${name}`);
  if (names.length === 0) return null;
  return {
    to: user.email,
    subject: 'You left something in your cart',
    text: `Hello ${user.name},\n\nThese items are still in your cart:\n\n${names.join('\n')}\n\nContinue here: ${new URL('/cart', env.APP_URL)}`,
  };
}

async function buildSalesReport(date: string): Promise<Message> {
  const period = getIndiaDayRange(date);
  const [paid, topProducts] = await Promise.all([
    sumPaidOrders(period),
    findTopProducts(period, 5),
  ]);
  const top = topProducts.map(({ name, quantity }) => `- ${name}: ${quantity} sold`);
  return {
    to: await findActiveEmailsByRole(['admin', 'manager']),
    subject: `Sales report for ${formatIndiaDate(date)}`,
    text: [
      `Orders paid: ${paid.count}`,
      `Sales: ${formatRupees(paid.amountPaise)} (before refunds)`,
      ...(top.length ? ['', 'Top products:', ...top] : []),
    ].join('\n'),
  };
}

/** Uses current data, and returns null when the email no longer makes sense. */
async function buildMessage({ kind, refId, detail }: NotificationDocument): Promise<Message | null> {
  switch (kind) {
    case 'order-status':
      return buildOrderMessage(refId, detail ?? '');
    case 'low-stock':
      return buildLowStockMessage(refId);
    case 'cart-reminder':
      return buildCartReminder(refId);
    case 'sales-report':
      return buildSalesReport(refId);
  }
}

/**
 * Sends one email from the outbox. Running it twice, even at the same moment, sends one.
 * The exception: if the process dies after the mail server accepts the email and before we
 * save that, it is sent again. The fixed message ID lets mail programs spot the copy.
 */
export async function deliverNotification(id: string): Promise<void> {
  const notification = await claimNotification(id);
  if (!notification) return;

  let message: Message | null;
  try {
    message = await buildMessage(notification);
    if (message && message.to.length > 0) {
      await sendEmail({ ...message, messageId: `<${id}@commercehub>` });
    }
  } catch (err) {
    await unlockNotification(id); // not sent, so a retry may start at once
    throw err;
  }
  await finishNotification(id, message && message.to.length > 0 ? 'sent' : 'skipped');
}
