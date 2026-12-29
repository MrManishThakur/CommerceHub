import { withTransaction } from '../../config/database';
import { logger } from '../../config/logger';
import { AppError } from '../../utils/app-error';
import { createRandomToken } from '../../utils/tokens';
import * as authRepository from '../auth/auth.repository';
import { requestPasswordReset } from '../auth/auth.service';
import { deleteCart } from '../cart/cart.repository';
import { hasOpenOrders } from '../orders/order.repository';
import * as userRepository from '../users/user.repository';
import type { ListUsersInput } from '../users/user.schema';
import { createUser, listUsers, toUserDetails, type UserDetails } from '../users/user.service';
import type { CustomerDocument } from './customer.model';
import * as customerRepository from './customer.repository';
import type { AddressInput, CreateCustomerInput, UpdateCustomerInput } from './customer.schema';

export interface Address extends AddressInput {
  id: string;
  isDefault: boolean;
}

export type CustomerDetails = Omit<UserDetails, 'role'> & { addresses: Address[] };

const customerNotFound = () => new AppError(404, 'Customer not found');
const addressNotFound = () => new AppError(404, 'Address not found');

function toAddresses({ addresses, defaultAddressId }: CustomerDocument): Address[] {
  const chosen = addresses.find(({ _id }) => defaultAddressId?.equals(_id)) ?? addresses[0];
  return addresses.map((address) => ({
    id: address._id.toString(),
    fullName: address.fullName,
    phone: address.phone,
    line1: address.line1,
    line2: address.line2,
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    country: address.country,
    isDefault: address === chosen,
  }));
}

export async function getCustomer(id: string): Promise<CustomerDetails> {
  const [user, customer] = await Promise.all([
    userRepository.findCustomerUser(id),
    customerRepository.findCustomer(id),
  ]);
  if (!user || !customer) throw customerNotFound();
  const { role: _role, ...details } = toUserDetails(user);
  return { ...details, addresses: toAddresses(customer) };
}

export async function listCustomers(search: Omit<ListUsersInput, 'role'>) {
  const { users, total } = await listUsers({ ...search, role: 'customer' });
  return { customers: users.map(({ role: _role, ...customer }) => customer), total };
}

/** Staff never choose the password. The customer sets one from the emailed link. */
export async function createCustomer(input: CreateCustomerInput): Promise<CustomerDetails> {
  const { id } = await createUser({ ...input, password: createRandomToken() }, 'customer');
  requestPasswordReset(input.email).catch((err: unknown) => {
    logger.error({ err }, 'Could not send the set-password email');
  });
  return getCustomer(id);
}

export async function updateCustomer(
  id: string,
  changes: UpdateCustomerInput,
): Promise<CustomerDetails> {
  if (!(await userRepository.updateCustomerUser(id, changes))) throw customerNotFound();
  return getCustomer(id);
}

/**
 * Removes the account for good. Finished orders stay, including their shipping address,
 * as sales records. To only block access, disable the account instead.
 */
export async function deleteCustomer(id: string): Promise<void> {
  await withTransaction(async (session) => {
    if (!(await userRepository.deleteCustomerUser(id, session))) throw customerNotFound();
    // Checkout locks the cart, so deleting it here conflicts with a checkout in progress.
    await deleteCart(id, session);
    if (await hasOpenOrders(id, session)) {
      throw new AppError(409, 'This customer has open orders');
    }
    await customerRepository.deleteCustomer(id, session);
    await authRepository.deleteUserSessions(id, session);
    await authRepository.deletePasswordReset(id, session);
  });
}

export async function addAddress(customerId: string, address: AddressInput): Promise<Address[]> {
  const customer = await customerRepository.addAddress(customerId, address);
  if (customer) return toAddresses(customer);
  if (!(await customerRepository.findCustomer(customerId))) throw customerNotFound();
  throw new AppError(409, `You can save up to ${customerRepository.MAX_ADDRESSES} addresses`);
}

export async function replaceAddress(
  customerId: string,
  addressId: string,
  address: AddressInput,
): Promise<Address[]> {
  const customer = await customerRepository.replaceAddress(customerId, addressId, address);
  if (!customer) throw addressNotFound();
  return toAddresses(customer);
}

export async function removeAddress(customerId: string, addressId: string): Promise<Address[]> {
  const customer = await customerRepository.removeAddress(customerId, addressId);
  if (!customer) throw addressNotFound();
  return toAddresses(customer);
}

export async function setDefaultAddress(customerId: string, addressId: string): Promise<Address[]> {
  const customer = await customerRepository.setDefaultAddress(customerId, addressId);
  if (!customer) throw addressNotFound();
  return toAddresses(customer);
}
