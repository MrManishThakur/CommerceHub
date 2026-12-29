import { afterCommit, withTransaction } from '../../config/database';
import { logger } from '../../config/logger';
import { disconnectUser } from '../../sockets/realtime';
import { AppError } from '../../utils/app-error';
import { createRandomToken } from '../../utils/tokens';
import { removeIpAddresses } from '../activity-logs/activity.repository';
import { describeChanges, recordActivity } from '../activity-logs/activity.service';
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
export async function createCustomer(
  input: CreateCustomerInput,
  actorId: string,
): Promise<CustomerDetails> {
  const user = { ...input, password: createRandomToken() };
  const { id } = await createUser(user, 'customer', actorId);
  requestPasswordReset(input.email).catch((err: unknown) => {
    logger.error({ err }, 'Could not send the set-password email');
  });
  return getCustomer(id);
}

export async function updateCustomer(
  id: string,
  changes: UpdateCustomerInput,
  actorId: string,
): Promise<CustomerDetails> {
  await withTransaction(async (session) => {
    const before = await userRepository.findCustomerUser(id, session);
    const after = await userRepository.updateCustomerUser(id, changes, session);
    if (!before || !after) throw customerNotFound();
    const details = describeChanges(toUserDetails(before), toUserDetails(after), {
      hide: ['name', 'phone'],
    });
    if (details) {
      await recordActivity({ action: 'customer.updated', actorId, targetId: id, details }, session);
    }
  });
  return getCustomer(id);
}

/**
 * Removes the account for good. Finished orders stay, including their shipping address,
 * as sales records. To only block access, disable the account instead.
 */
export async function deleteCustomer(id: string, actorId: string): Promise<void> {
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
    await removeIpAddresses(id, session);
    await recordActivity({ action: 'customer.deleted', actorId, targetId: id }, session);
    afterCommit(session, () => disconnectUser(id));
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
