import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { ORDER_STATUSES } from './order.status';

/** A copy of the product at checkout, so later product changes never affect old orders. */
const orderItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    sku: { type: String, required: true },
    unitPricePaise: { type: Number, required: true },
    quantity: { type: Number, required: true },
    lineTotalPaise: { type: Number, required: true },
  },
  { _id: false },
);

const shippingAddressSchema = new Schema(
  {
    fullName: { type: String, required: true },
    phone: { type: String, required: true },
    line1: { type: String, required: true },
    line2: { type: String, default: '' },
    city: { type: String, required: true },
    state: { type: String, required: true },
    postalCode: { type: String, required: true },
    country: { type: String, required: true },
  },
  { _id: false },
);

const statusChangeSchema = new Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    at: { type: Date, required: true },
    /** null when the system made the change. */
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    items: { type: [orderItemSchema], required: true },
    totalPaise: { type: Number, required: true },
    currency: { type: String, required: true, default: 'INR' },
    shippingAddress: { type: shippingAddressSchema, required: true },
    status: { type: String, enum: ORDER_STATUSES, required: true, default: 'pending' },
    statusHistory: { type: [statusChangeSchema], required: true },
    /** When the payment was confirmed. Never removed, not even by a later cancellation. */
    paidAt: { type: Date },
    /** When the stock held for an unpaid order may be released. null once it is settled. */
    reservationExpiresAt: { type: Date, default: null },
    idempotencyKey: { type: String, required: true },
    /** Detects the same key being sent with a different request. */
    requestHash: { type: String, required: true },
  },
  { timestamps: true },
);

orderSchema.index({ customerId: 1, idempotencyKey: 1 }, { unique: true });
orderSchema.index({ customerId: 1, createdAt: -1, _id: -1 });
orderSchema.index({ status: 1, createdAt: -1, _id: -1 });
orderSchema.index({ createdAt: -1, _id: -1 });

// Sparse: orders that were never paid are left out.
orderSchema.index({ paidAt: 1 }, { sparse: true });

// Only unpaid orders are in this index, so it stays small.
orderSchema.index({ reservationExpiresAt: 1 }, { partialFilterExpression: { status: 'pending' } });

export type OrderDocument = HydratedDocument<InferSchemaType<typeof orderSchema>>;
export const OrderModel = model('Order', orderSchema);
