import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const productSchema = new Schema(
  {
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
    sku: { type: String, required: true, unique: true },
    description: { type: String, default: '' },
    /** Whole paise: 49900 means ₹499.00. */
    pricePaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    /** null only when an inactive product's category was deleted. */
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    isActive: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// Exact-match fields first, then the sort fields, so MongoDB reads results already in order.
// _id breaks ties, so a product cannot appear on two pages.
productSchema.index({ createdAt: -1, _id: -1 }); // staff also list active and inactive together
productSchema.index({ isActive: 1, createdAt: -1, _id: -1 });
productSchema.index({ isActive: 1, pricePaise: 1, _id: 1 });
productSchema.index({ isActive: 1, categoryId: 1, createdAt: -1, _id: -1 });
productSchema.index({ isActive: 1, categoryId: 1, pricePaise: 1, _id: 1 });
productSchema.index(
  { name: 'text', sku: 'text', description: 'text' },
  { name: 'product_search', weights: { name: 10, sku: 10, description: 1 } },
);

export type ProductDocument = HydratedDocument<InferSchemaType<typeof productSchema>>;
export const ProductModel = model('Product', productSchema);
