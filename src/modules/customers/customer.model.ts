import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const addressSchema = new Schema({
  fullName: { type: String, required: true },
  phone: { type: String, required: true },
  line1: { type: String, required: true },
  line2: { type: String, default: '' },
  city: { type: String, required: true },
  state: { type: String, required: true },
  postalCode: { type: String, required: true },
  country: { type: String, required: true },
});

/** Shopping details. The name, email and login live in `users`. */
const customerSchema = new Schema(
  {
    /** Same as the user's ID. */
    _id: { type: Schema.Types.ObjectId, required: true },
    addresses: { type: [addressSchema], default: [] },
    /** When empty or no longer present, the first address is the default. */
    defaultAddressId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true },
);

export type CustomerDocument = HydratedDocument<InferSchemaType<typeof customerSchema>>;
export const CustomerModel = model('Customer', customerSchema);
