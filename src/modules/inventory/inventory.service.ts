import type { ClientSession } from 'mongoose';
import { afterCommit, withTransaction } from '../../config/database';
import { announceLowStock } from '../../sockets/realtime';
import { getIndiaDate } from '../../utils/india-time';
import { AppError } from '../../utils/app-error';
import { recordActivity } from '../activity-logs/activity.service';
import { addNotification } from '../notifications/outbox';
import type { InventoryDocument, MovementDocument, MovementType } from './inventory.model';
import * as inventoryRepository from './inventory.repository';
import type { AdjustStockInput } from './inventory.schema';

const notFound = () => new AppError(404, 'Inventory not found for this product');

function toInventory(inventory: InventoryDocument) {
  const { available, reserved, lowStockThreshold } = inventory;
  return {
    productId: inventory.id as string,
    available,
    reserved,
    lowStockThreshold,
    isLowStock: available <= lowStockThreshold,
    updatedAt: inventory.updatedAt,
  };
}

function toMovement(movement: MovementDocument) {
  return {
    id: movement.id as string,
    type: movement.type,
    availableChange: movement.availableChange,
    reservedChange: movement.reservedChange,
    availableAfter: movement.availableAfter,
    reservedAfter: movement.reservedAfter,
    reason: movement.reason ?? null,
    note: movement.note ?? null,
    actorId: movement.actorId?.toString() ?? null,
    orderId: movement.orderId?.toString() ?? null,
    createdAt: movement.createdAt,
  };
}

export type Inventory = ReturnType<typeof toInventory>;
export type Movement = ReturnType<typeof toMovement>;

interface StockChange {
  productId: string;
  type: MovementType;
  available: number;
  reserved: number;
  reason?: string;
  note?: string;
  actorId?: string;
  orderId?: string;
}

/** Changes stock and records the movement in the caller's transaction: both happen, or neither. */
async function applyChange(change: StockChange, session: ClientSession) {
  const { productId, available, reserved, ...details } = change;
  const inventory = await inventoryRepository.changeStock(
    productId,
    { available, reserved },
    session,
  );
  if (!inventory) {
    const current = await inventoryRepository.findInventory(productId, session);
    if (!current) throw notFound();
    throw new AppError(409, 'Not enough stock', [
      { path: productId, message: `${current.available} available, ${current.reserved} reserved` },
    ]);
  }
  const movement = await inventoryRepository.insertMovement(
    {
      ...details,
      productId,
      availableChange: available,
      reservedChange: reserved,
      availableAfter: inventory.available,
      reservedAfter: inventory.reserved,
    },
    session,
  );
  const { available: after, lowStockThreshold } = inventory;
  // Only when crossing the level. Emails at most once a day, so busy products cause no spam.
  if (after <= lowStockThreshold && after - available > lowStockThreshold) {
    afterCommit(session, () =>
      announceLowStock({ productId, available: after, lowStockThreshold }),
    );
    await addNotification({ kind: 'low-stock', refId: productId, once: getIndiaDate() }, session);
  }
  return { inventory: toInventory(inventory), movement: toMovement(movement) };
}

export async function adjustStock(
  productId: string,
  { quantity, ...details }: AdjustStockInput,
  actorId: string,
): Promise<{ inventory: Inventory; movement: Movement }> {
  return withTransaction(async (session) => {
    const result = await applyChange(
      { ...details, productId, type: 'adjustment', available: quantity, reserved: 0, actorId },
      session,
    );
    const { available } = result.inventory;
    await recordActivity(
      {
        action: 'stock.adjusted',
        actorId,
        targetId: productId,
        details: { quantity, reason: details.reason, available },
      },
      session,
    );
    return result;
  });
}

// Used by orders and payments. They take a session, so that stock changes in the same
// transaction as the order. `quantity` must be a positive whole number.

/** Checkout: holds stock for an order. */
export async function reserveStock(
  productId: string,
  quantity: number,
  session: ClientSession,
  orderId?: string,
): Promise<void> {
  assertQuantity(quantity);
  await applyChange(
    { productId, type: 'reservation', available: -quantity, reserved: quantity, orderId },
    session,
  );
}

/** Cancelled, failed or expired: puts held stock back on sale. */
export async function releaseStock(
  productId: string,
  quantity: number,
  session: ClientSession,
  orderId?: string,
): Promise<void> {
  assertQuantity(quantity);
  await applyChange(
    { productId, type: 'release', available: quantity, reserved: -quantity, orderId },
    session,
  );
}

/** Paid: held stock is sold for good. */
export async function commitStock(
  productId: string,
  quantity: number,
  session: ClientSession,
  orderId?: string,
): Promise<void> {
  assertQuantity(quantity);
  await applyChange(
    { productId, type: 'sale', available: 0, reserved: -quantity, orderId },
    session,
  );
}

/** A paid order was cancelled before shipping: sold stock goes back on sale. */
export async function returnStock(
  productId: string,
  quantity: number,
  session: ClientSession,
  orderId?: string,
): Promise<void> {
  assertQuantity(quantity);
  // A sold product may have been deleted since. Its order must still be cancellable.
  if (!(await inventoryRepository.findInventory(productId, session))) return;
  await applyChange(
    { productId, type: 'return', available: quantity, reserved: 0, orderId },
    session,
  );
}

/** A negative quantity would turn a reservation into free stock. */
function assertQuantity(quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error(`Invalid stock quantity: ${quantity}`);
  }
}

export async function getInventory(productId: string): Promise<Inventory> {
  const inventory = await inventoryRepository.findInventory(productId);
  if (!inventory) throw notFound();
  return toInventory(inventory);
}

export async function setLowStockThreshold(
  productId: string,
  threshold: number,
  actorId: string,
): Promise<Inventory> {
  return withTransaction(async (session) => {
    const before = await inventoryRepository.findInventory(productId, session);
    const inventory = await inventoryRepository.updateThreshold(productId, threshold, session);
    if (!before || !inventory) throw notFound();
    if (before.lowStockThreshold !== threshold) {
      await recordActivity(
        {
          action: 'stock.threshold_changed',
          actorId,
          targetId: productId,
          details: { from: before.lowStockThreshold, to: threshold },
        },
        session,
      );
    }
    return toInventory(inventory);
  });
}

export async function listMovements(
  productId: string,
  page: { page: number; limit: number },
): Promise<{ movements: Movement[]; total: number }> {
  if (!(await inventoryRepository.findInventory(productId))) throw notFound();
  const { movements, total } = await inventoryRepository.findMovements(productId, page);
  return { movements: movements.map(toMovement), total };
}

export async function listLowStock(page: { page: number; limit: number }) {
  return inventoryRepository.findLowStock(page);
}
