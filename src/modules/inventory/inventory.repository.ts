import type { ClientSession } from 'mongoose';
import { ProductModel } from '../products/product.model';
import {
  InventoryModel,
  MovementModel,
  type InventoryDocument,
  type MovementDocument,
  type MovementType,
} from './inventory.model';

export interface NewMovement {
  productId: string;
  type: MovementType;
  availableChange: number;
  reservedChange: number;
  availableAfter: number;
  reservedAfter: number;
  reason?: string;
  note?: string;
  actorId?: string;
  orderId?: string;
}

export interface LowStockItem {
  productId: string;
  name: string;
  sku: string;
  available: number;
  reserved: number;
  lowStockThreshold: number;
}

interface Page {
  page: number;
  limit: number;
}

export async function insertInventory(productId: string, session: ClientSession): Promise<void> {
  await InventoryModel.create([{ _id: productId }], { session });
}

export async function findInventory(
  productId: string,
  session: ClientSession | null = null,
): Promise<InventoryDocument | null> {
  return InventoryModel.findById(productId).session(session);
}

/** Available quantity by product ID. Products without a record are left out. */
export async function findAvailableStock(
  productIds: string[],
  session: ClientSession | null = null,
): Promise<Map<string, number>> {
  const records = await InventoryModel.find({ _id: { $in: productIds } }).session(session);
  return new Map(records.map((record) => [record.id, record.available]));
}

/**
 * The only function that changes stock. The filter and the update are one atomic step, so
 * nothing can happen between checking the stock and changing it. Returns null when there
 * is not enough stock or no such product.
 */
export async function changeStock(
  productId: string,
  { available, reserved }: { available: number; reserved: number },
  session: ClientSession,
): Promise<InventoryDocument | null> {
  return InventoryModel.findOneAndUpdate(
    {
      _id: productId,
      ...(available < 0 && { available: { $gte: -available } }),
      ...(reserved < 0 && { reserved: { $gte: -reserved } }),
    },
    { $inc: { available, reserved } },
    { session, returnDocument: 'after' },
  );
}

export async function insertMovement(
  movement: NewMovement,
  session: ClientSession,
): Promise<MovementDocument> {
  const [created] = await MovementModel.create([movement], { session });
  return created!;
}

export async function findMovements(
  productId: string,
  { page, limit }: Page,
): Promise<{ movements: MovementDocument[]; total: number }> {
  const [movements, total] = await Promise.all([
    MovementModel.find({ productId })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    MovementModel.countDocuments({ productId }),
  ]);
  return { movements, total };
}

export async function updateThreshold(
  productId: string,
  lowStockThreshold: number,
  session: ClientSession,
): Promise<InventoryDocument | null> {
  return InventoryModel.findOneAndUpdate(
    { _id: productId },
    { lowStockThreshold },
    { session, returnDocument: 'after' },
  );
}

/** Active products at or below their threshold, emptiest first. */
export async function findLowStock({
  page,
  limit,
}: Page): Promise<{ items: LowStockItem[]; total: number }> {
  const [result] = await InventoryModel.aggregate<{
    items: LowStockItem[];
    count: { total: number }[];
  }>([
    // Comparing two fields cannot use an index, so this reads one small record per product.
    { $match: { $expr: { $lte: ['$available', '$lowStockThreshold'] } } },
    {
      $lookup: {
        from: ProductModel.collection.name,
        localField: '_id',
        foreignField: '_id',
        as: 'product',
      },
    },
    { $unwind: '$product' },
    { $match: { 'product.isActive': true } },
    {
      $facet: {
        items: [
          { $sort: { available: 1, _id: 1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              productId: { $toString: '$_id' },
              name: '$product.name',
              sku: '$product.sku',
              available: 1,
              reserved: 1,
              lowStockThreshold: 1,
            },
          },
        ],
        count: [{ $count: 'total' }],
      },
    },
  ]);
  return { items: result?.items ?? [], total: result?.count[0]?.total ?? 0 };
}

/** Returns false while stock is still reserved for an order. */
export async function deleteUnreservedInventory(
  productId: string,
  session: ClientSession,
): Promise<boolean> {
  const result = await InventoryModel.deleteOne({ _id: productId, reserved: 0 }, { session });
  return result.deletedCount === 1;
}
