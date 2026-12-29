import type { PipelineStage } from 'mongoose';
import { INDIA_TIME_ZONE } from '../../utils/india-time';
import { OrderModel } from '../orders/order.model';
import { PaymentModel } from '../payments/payment.model';

/** At or after `start`, and before `end`. */
export interface Period {
  start: Date;
  end: Date;
}

export interface Totals {
  count: number;
  amountPaise: number;
}

export interface TopProduct {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  revenuePaise: number;
}

const within = ({ start, end }: Period) => ({ $gte: start, $lt: end });

/** The month in India, such as "2026-01". */
const indiaMonth = (field: string) => ({
  $dateToString: { date: field, format: '%Y-%m', timezone: INDIA_TIME_ZONE },
});

/** Orders by the moment they were paid, including any that were cancelled later. */
const paidOrders = (period: Period): PipelineStage[] => [
  { $match: { paidAt: within(period) } },
  { $project: { at: '$paidAt', amountPaise: '$totalPaise' } },
];

/** Refunds by the moment the money went back, whenever the order was paid. */
const refunds = (period: Period): PipelineStage[] => [
  { $match: { refundedAt: within(period) } },
  // A payment that arrived after its order had expired was never a sale, so skip its refund.
  {
    $lookup: {
      from: OrderModel.collection.name,
      localField: '_id',
      foreignField: '_id',
      pipeline: [{ $match: { paidAt: { $exists: true } } }, { $project: { _id: 1 } }],
      as: 'sale',
    },
  },
  { $match: { sale: { $ne: [] } } },
  { $project: { at: '$refundedAt', amountPaise: 1 } },
];

const sum = (groupId: unknown): PipelineStage => ({
  $group: { _id: groupId, count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } },
});

const NOTHING: Totals = { count: 0, amountPaise: 0 };

export async function sumPaidOrders(period: Period): Promise<Totals> {
  const [totals] = await OrderModel.aggregate<Totals>([...paidOrders(period), sum(null)]);
  return totals ?? NOTHING;
}

export async function sumRefunds(period: Period): Promise<Totals> {
  const [totals] = await PaymentModel.aggregate<Totals>([...refunds(period), sum(null)]);
  return totals ?? NOTHING;
}

/** Both by month in India. Months without any are missing. */
export async function sumByMonth(
  period: Period,
): Promise<{ sales: Map<string, Totals>; refunds: Map<string, Totals> }> {
  const byMonth = sum(indiaMonth('$at'));
  const [paid, refunded] = await Promise.all([
    OrderModel.aggregate<Totals & { _id: string }>([...paidOrders(period), byMonth]),
    PaymentModel.aggregate<Totals & { _id: string }>([...refunds(period), byMonth]),
  ]);
  return {
    sales: new Map(paid.map((row) => [row._id, row])),
    refunds: new Map(refunded.map((row) => [row._id, row])),
  };
}

/** Uses the copies inside each order, so renamed and deleted products are still correct. */
export async function findTopProducts(period: Period, limit: number): Promise<TopProduct[]> {
  return OrderModel.aggregate<TopProduct>([
    { $match: { paidAt: within(period) } },
    { $sort: { paidAt: 1 } }, // so that $last below is the latest name
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.productId',
        name: { $last: '$items.name' },
        sku: { $last: '$items.sku' },
        quantity: { $sum: '$items.quantity' },
        revenuePaise: { $sum: '$items.lineTotalPaise' },
      },
    },
    { $sort: { quantity: -1, _id: 1 } },
    { $limit: limit },
    {
      $project: {
        _id: 0,
        productId: { $toString: '$_id' },
        name: 1,
        sku: 1,
        quantity: 1,
        revenuePaise: 1,
      },
    },
  ]);
}
