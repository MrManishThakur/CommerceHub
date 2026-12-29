import type { ClientSession, QueryFilter, Types } from 'mongoose';
import type { AddressInput } from '../customers/customer.schema';
import { OrderModel, type OrderDocument } from './order.model';
import { OPEN_STATUSES, type OrderStatus } from './order.status';

export interface NewOrder {
  _id: Types.ObjectId;
  orderNumber: string;
  customerId: string;
  items: {
    productId: string;
    name: string;
    sku: string;
    unitPricePaise: number;
    quantity: number;
    lineTotalPaise: number;
  }[];
  totalPaise: number;
  shippingAddress: AddressInput;
  reservationExpiresAt: Date;
  idempotencyKey: string;
  requestHash: string;
}

export interface OrderSearch {
  customerId?: string;
  status?: OrderStatus;
  orderNumber?: string;
  page: number;
  limit: number;
}

export async function insertOrder(
  order: NewOrder,
  session: ClientSession,
): Promise<OrderDocument> {
  const statusHistory = [{ status: 'pending', at: new Date(), actorId: order.customerId }];
  const [created] = await OrderModel.create([{ ...order, statusHistory }], { session });
  return created!;
}

export async function findOrderByKey(
  customerId: string,
  idempotencyKey: string,
  session: ClientSession,
): Promise<OrderDocument | null> {
  return OrderModel.findOne({ customerId, idempotencyKey }).session(session);
}

/** With a customer ID, finds the order only if it belongs to that customer. */
export async function findOrder(
  id: string,
  customerId?: string,
  session: ClientSession | null = null,
): Promise<OrderDocument | null> {
  return OrderModel.findOne({ _id: id, ...(customerId && { customerId }) }).session(session);
}

export async function findOrders({
  page,
  limit,
  ...search
}: OrderSearch): Promise<{ orders: OrderDocument[]; total: number }> {
  const filter: QueryFilter<OrderDocument> = { ...search };
  const [orders, total] = await Promise.all([
    OrderModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    OrderModel.countDocuments(filter),
  ]);
  return { orders, total };
}

/** Changes the status only if it is still `from`. */
export async function updateOrderStatus(
  id: string,
  from: OrderStatus,
  change: { status: OrderStatus; at: Date; actorId: string | null; note: string | null },
  session: ClientSession,
): Promise<OrderDocument | null> {
  return OrderModel.findOneAndUpdate(
    { _id: id, status: from },
    {
      $set: { status: change.status, reservationExpiresAt: null },
      $push: { statusHistory: change },
    },
    { session, returnDocument: 'after' },
  );
}

export async function hasOpenOrders(customerId: string, session: ClientSession): Promise<boolean> {
  const found = await OrderModel.exists({ customerId, status: { $in: OPEN_STATUSES } }).session(
    session,
  );
  return found !== null;
}

/** Unpaid orders whose reservation ended before `before`, oldest first. */
export async function findExpiredOrderIds(before: Date): Promise<string[]> {
  const orders = await OrderModel.find({
    status: 'pending',
    reservationExpiresAt: { $lte: before },
  })
    .sort({ reservationExpiresAt: 1 })
    .limit(200)
    .select('_id')
    .lean();
  return orders.map(({ _id }) => _id.toString());
}

export interface SalesSummary {
  orders: number;
  revenuePaise: number;
  topProducts: { name: string; quantity: number }[];
}

/** Orders paid in this period, including any that were cancelled later. */
export async function summarizeSales({ start, end }: { start: Date; end: Date }): Promise<SalesSummary> {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const [result] = await OrderModel.aggregate<{
    totals: { orders: number; revenuePaise: number }[];
    topProducts: { name: string; quantity: number }[];
  }>([
    {
      $match: {
        // An order must be paid soon after it is created, so this lets the index do the work.
        createdAt: { $gte: new Date(start.getTime() - DAY_MS), $lt: end },
        statusHistory: { $elemMatch: { status: 'confirmed', at: { $gte: start, $lt: end } } },
      },
    },
    {
      $facet: {
        totals: [
          { $group: { _id: null, orders: { $sum: 1 }, revenuePaise: { $sum: '$totalPaise' } } },
        ],
        topProducts: [
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.productId',
              name: { $first: '$items.name' },
              quantity: { $sum: '$items.quantity' },
            },
          },
          { $sort: { quantity: -1, _id: 1 } },
          { $limit: 5 },
          { $project: { _id: 0, name: 1, quantity: 1 } },
        ],
      },
    },
  ]);
  return {
    orders: result?.totals[0]?.orders ?? 0,
    revenuePaise: result?.totals[0]?.revenuePaise ?? 0,
    topProducts: result?.topProducts ?? [],
  };
}
