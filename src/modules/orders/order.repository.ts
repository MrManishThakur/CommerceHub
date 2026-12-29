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
      $set: {
        status: change.status,
        reservationExpiresAt: null,
        ...(change.status === 'confirmed' && { paidAt: change.at }),
      },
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
