import type { ClientSession } from 'mongoose';
import { CartModel, type CartDocument } from './cart.model';
import type { CartItem } from './cart.view';

function toItems(cart: CartDocument | null): CartItem[] {
  return (cart?.items ?? []).map(({ productId, quantity, seenPricePaise }) => ({
    productId: productId.toString(),
    quantity,
    seenPricePaise,
  }));
}

export async function findCartItems(customerId: string): Promise<CartItem[]> {
  return toItems(await CartModel.findById(customerId));
}

/**
 * Reads the cart and writes to it, creating it if needed. A second transaction changing
 * the same cart then conflicts and is retried with the new items, so no change is lost.
 */
export async function lockCart(customerId: string, session: ClientSession): Promise<CartItem[]> {
  const cart = await CartModel.findOneAndUpdate(
    { _id: customerId },
    { $inc: { lockVersion: 1 } },
    { session, upsert: true, returnDocument: 'after' },
  );
  return toItems(cart);
}

export async function saveCartItems(
  customerId: string,
  items: CartItem[],
  session: ClientSession,
): Promise<void> {
  await CartModel.updateOne({ _id: customerId }, { items }, { session });
}

export async function removeCartItem(customerId: string, productId: string): Promise<void> {
  await CartModel.updateOne({ _id: customerId }, { $pull: { items: { productId } } });
}

export async function deleteCart(
  customerId: string,
  session: ClientSession | null = null,
): Promise<void> {
  await CartModel.deleteOne({ _id: customerId }).session(session);
}

/** Carts with items whose last change was between these times. */
export async function findIdleCarts(
  from: Date,
  to: Date,
): Promise<{ customerId: string; updatedAt: Date }[]> {
  const carts = await CartModel.find({
    updatedAt: { $gt: from, $lte: to },
    'items.0': { $exists: true },
  })
    .select('updatedAt')
    .lean();
  return carts.map(({ _id, updatedAt }) => ({ customerId: _id.toString(), updatedAt }));
}
