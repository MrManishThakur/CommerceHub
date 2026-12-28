import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const categorySchema = new Schema(
  {
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
    /** Every category above this one, from the root down to its parent. */
    ancestors: { type: [Schema.Types.ObjectId], ref: 'Category', required: true, index: true },
    /** Changed only to make conflicting transactions collide. See lockCategory. */
    lockVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true },
);

export type CategoryDocument = HydratedDocument<InferSchemaType<typeof categorySchema>>;
export const CategoryModel = model('Category', categorySchema);
