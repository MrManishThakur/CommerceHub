import type { ClientSession } from 'mongoose';
import { withTransaction } from '../../config/database';
import { AppError } from '../../utils/app-error';
import { addNotification } from '../notifications/outbox';
import { findAvailableStock } from '../inventory/inventory.repository';
import { findProductById, findProductsByIds } from '../products/product.repository';
import * as cartRepository from './cart.repository';
import { MAX_CART_ITEMS, MAX_ITEM_QUANTITY } from './cart.schema';
import { buildCartView, type CartItem, type CartView } from './cart.view';

export async function getCart(customerId: string): Promise<CartView> {
  const items = await cartRepository.findCartItems(customerId);
  const ids = items.map(({ productId }) => productId);
  // One query for all products and one for all stock, however many items there are.
  const [products, stock] = await Promise.all([findProductsByIds(ids), findAvailableStock(ids)]);
  return buildCartView(items, new Map(products.map((product) => [product.id, product])), stock);
}

/** Checks the product and its stock, and returns the item with the current price. */
async function buildItem(
  productId: string,
  quantity: number,
  session: ClientSession,
): Promise<CartItem> {
  const product = await findProductById(productId, session);
  if (!product?.isActive) throw new AppError(404, 'Product not found');
  if (quantity > MAX_ITEM_QUANTITY) {
    throw new AppError(409, `You can buy up to ${MAX_ITEM_QUANTITY} of one product`);
  }
  // Early feedback only: nothing is held. Checkout reserves the stock.
  const available = (await findAvailableStock([productId], session)).get(productId) ?? 0;
  if (available < quantity) {
    throw new AppError(409, available === 0 ? 'Out of stock' : `Only ${available} available`);
  }
  return { productId, quantity, seenPricePaise: product.pricePaise };
}

/** Adds to the quantity when the product is already in the cart. */
export async function addItem(
  customerId: string,
  productId: string,
  quantity: number,
): Promise<CartView> {
  await withTransaction(async (session) => {
    const items = await cartRepository.lockCart(customerId, session);
    const index = items.findIndex((item) => item.productId === productId);
    if (index === -1 && items.length >= MAX_CART_ITEMS) {
      throw new AppError(409, `A cart can hold up to ${MAX_CART_ITEMS} different products`);
    }
    const total = quantity + (items[index]?.quantity ?? 0);
    const item = await buildItem(productId, total, session);
    const changed = index === -1 ? [...items, item] : items.with(index, item);
    await cartRepository.saveCartItems(customerId, changed, session);
  });
  return getCart(customerId);
}

/** Sets the exact quantity. This also accepts a changed price. */
export async function updateItem(
  customerId: string,
  productId: string,
  quantity: number,
): Promise<CartView> {
  await withTransaction(async (session) => {
    const items = await cartRepository.lockCart(customerId, session);
    const index = items.findIndex((item) => item.productId === productId);
    if (index === -1) throw new AppError(404, 'This product is not in your cart');
    const item = await buildItem(productId, quantity, session);
    await cartRepository.saveCartItems(customerId, items.with(index, item), session);
  });
  return getCart(customerId);
}

/** Succeeds even if the item is already gone, so a repeated click is harmless. */
export async function removeItem(customerId: string, productId: string): Promise<CartView> {
  await cartRepository.removeCartItem(customerId, productId);
  return getCart(customerId);
}

export async function clearCart(customerId: string): Promise<CartView> {
  await cartRepository.deleteCart(customerId);
  return getCart(customerId);
}

const HOUR_MS = 60 * 60 * 1000;

/** One reminder per idle cart. Changing the cart starts the 24 hours again. */
export async function remindAbandonedCarts(now = Date.now()): Promise<void> {
  // Two days, so a worker that was off for a while still catches up.
  const carts = await cartRepository.findIdleCarts(
    new Date(now - 72 * HOUR_MS),
    new Date(now - 24 * HOUR_MS),
  );
  for (const { customerId, updatedAt } of carts) {
    await addNotification({
      kind: 'cart-reminder',
      refId: customerId,
      once: String(updatedAt.getTime()),
    });
  }
}
