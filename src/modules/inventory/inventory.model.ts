import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const inventorySchema = new Schema(
  {
    /** Same as the product's ID. */
    _id: { type: Schema.Types.ObjectId, required: true },
    /** Can be sold now. */
    available: { type: Number, required: true, default: 0 },
    /** Held for orders that are not paid yet. */
    reserved: { type: Number, required: true, default: 0 },
    lowStockThreshold: { type: Number, required: true, default: 5 },
  },
  { timestamps: true },
);

export const MOVEMENT_TYPES = ['adjustment', 'reservation', 'release', 'sale', 'return'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

/** One record per stock change. Never updated or deleted. */
const movementSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    availableChange: { type: Number, required: true },
    reservedChange: { type: Number, required: true },
    availableAfter: { type: Number, required: true },
    reservedAfter: { type: Number, required: true },
    reason: { type: String, default: null },
    note: { type: String, default: null },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    /** Who made the change. null when the system did. */
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

movementSchema.index({ productId: 1, createdAt: -1, _id: -1 });

export type InventoryDocument = HydratedDocument<InferSchemaType<typeof inventorySchema>>;
export type MovementDocument = HydratedDocument<InferSchemaType<typeof movementSchema>>;
export const InventoryModel = model('Inventory', inventorySchema);
export const MovementModel = model('InventoryMovement', movementSchema);
