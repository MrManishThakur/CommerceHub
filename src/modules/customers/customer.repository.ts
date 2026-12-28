import type { ClientSession } from 'mongoose';
import { CustomerModel, type CustomerDocument } from './customer.model';
import type { AddressInput } from './customer.schema';

export const MAX_ADDRESSES = 10;

export async function insertCustomer(id: string, session: ClientSession): Promise<void> {
  await CustomerModel.create([{ _id: id }], { session });
}

export async function findCustomer(
  id: string,
  session: ClientSession | null = null,
): Promise<CustomerDocument | null> {
  return CustomerModel.findById(id).session(session);
}

/** The limit is part of the filter, so simultaneous requests cannot exceed it. */
export async function addAddress(
  customerId: string,
  address: AddressInput,
): Promise<CustomerDocument | null> {
  return CustomerModel.findOneAndUpdate(
    { _id: customerId, [`addresses.${MAX_ADDRESSES - 1}`]: { $exists: false } },
    { $push: { addresses: address } },
    { returnDocument: 'after' },
  );
}

// Every filter below includes the customer, so another customer's address ID matches nothing.

export async function replaceAddress(
  customerId: string,
  addressId: string,
  address: AddressInput,
): Promise<CustomerDocument | null> {
  return CustomerModel.findOneAndUpdate(
    { _id: customerId, 'addresses._id': addressId },
    { $set: { 'addresses.$': { ...address, _id: addressId } } },
    { returnDocument: 'after' },
  );
}

export async function removeAddress(
  customerId: string,
  addressId: string,
): Promise<CustomerDocument | null> {
  return CustomerModel.findOneAndUpdate(
    { _id: customerId, 'addresses._id': addressId },
    { $pull: { addresses: { _id: addressId } } },
    { returnDocument: 'after' },
  );
}

export async function setDefaultAddress(
  customerId: string,
  addressId: string,
): Promise<CustomerDocument | null> {
  return CustomerModel.findOneAndUpdate(
    { _id: customerId, 'addresses._id': addressId },
    { defaultAddressId: addressId },
    { returnDocument: 'after' },
  );
}

export async function deleteCustomer(id: string, session: ClientSession): Promise<void> {
  await CustomerModel.deleteOne({ _id: id }, { session });
}
