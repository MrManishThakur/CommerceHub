import type { Request, RequestHandler } from 'express';
import { currentUser } from '../../middleware/auth';
import { sendSuccess } from '../../utils/api-response';
import { idParamsSchema, paginationMeta } from '../../utils/validation';
import { listCustomersSchema } from '../users/user.schema';
import {
  addressParamsSchema,
  addressSchema,
  createCustomerSchema,
  defaultAddressSchema,
  updateCustomerSchema,
} from './customer.schema';
import * as customerService from './customer.service';

/** For /me routes the ID comes only from the verified token, never from the request. */
const ownId = (req: Request) => currentUser(req).id;

const idParam = (req: Request) => idParamsSchema.parse(req.params).id;
const addressIdParam = (req: Request) => addressParamsSchema.parse(req.params).addressId;

export const getMe: RequestHandler = async (req, res) => {
  sendSuccess(res, { customer: await customerService.getCustomer(ownId(req)) });
};

export const updateMe: RequestHandler = async (req, res) => {
  const changes = updateCustomerSchema.parse(req.body);
  const customer = await customerService.updateCustomer(ownId(req), changes, ownId(req));
  sendSuccess(res, { customer }, { message: 'Profile updated' });
};

export const addAddress: RequestHandler = async (req, res) => {
  const addresses = await customerService.addAddress(ownId(req), addressSchema.parse(req.body));
  sendSuccess(res, { addresses }, { statusCode: 201, message: 'Address added' });
};

export const replaceAddress: RequestHandler = async (req, res) => {
  const address = addressSchema.parse(req.body);
  const addresses = await customerService.replaceAddress(ownId(req), addressIdParam(req), address);
  sendSuccess(res, { addresses }, { message: 'Address updated' });
};

export const removeAddress: RequestHandler = async (req, res) => {
  const addresses = await customerService.removeAddress(ownId(req), addressIdParam(req));
  sendSuccess(res, { addresses }, { message: 'Address deleted' });
};

export const setDefaultAddress: RequestHandler = async (req, res) => {
  const { addressId } = defaultAddressSchema.parse(req.body);
  const addresses = await customerService.setDefaultAddress(ownId(req), addressId);
  sendSuccess(res, { addresses }, { message: 'Default address updated' });
};

export const list: RequestHandler = async (req, res) => {
  const query = listCustomersSchema.parse(req.query);
  const { customers, total } = await customerService.listCustomers(query);
  sendSuccess(res, { customers }, { meta: paginationMeta(query, total) });
};

export const get: RequestHandler = async (req, res) => {
  sendSuccess(res, { customer: await customerService.getCustomer(idParam(req)) });
};

export const create: RequestHandler = async (req, res) => {
  const input = createCustomerSchema.parse(req.body);
  const customer = await customerService.createCustomer(input, currentUser(req).id);
  sendSuccess(res, { customer }, { statusCode: 201, message: 'Customer created' });
};

export const update: RequestHandler = async (req, res) => {
  const changes = updateCustomerSchema.parse(req.body);
  const customer = await customerService.updateCustomer(idParam(req), changes, currentUser(req).id);
  sendSuccess(res, { customer }, { message: 'Customer updated' });
};

export const remove: RequestHandler = async (req, res) => {
  await customerService.deleteCustomer(idParam(req), currentUser(req).id);
  sendSuccess(res, null, { message: 'Customer deleted' });
};
