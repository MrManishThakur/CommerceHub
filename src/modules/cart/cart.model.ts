import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const cartItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true },
    /** Only for telling the customer about a price change. Never used in a total. */
    seenPricePaise: { type: Number, required: true },
  },
  { _id: false },
);

const cartSchema = new Schema(
  {
    /** Same as the customer's ID, so each customer has exactly one cart. */
    _id: { type: Schema.Types.ObjectId, required: true },
    items: { type: [cartItemSchema], default: [] },
    /** Changed only to make simultaneous changes to one cart collide. See lockCart. */
    lockVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true },
);

cartSchema.index({ updatedAt: 1 });

export type CartDocument = HydratedDocument<InferSchemaType<typeof cartSchema>>;
export const CartModel = model('Cart', cartSchema);
