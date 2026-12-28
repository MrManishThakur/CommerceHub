import type { Request, RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import type { AuthUser } from '../../utils/tokens';
import { idParamsSchema, paginationMeta } from '../../utils/validation';
import {
  cancelOrderSchema,
  checkoutSchema,
  idempotencyKeySchema,
  listOrdersSchema,
  updateStatusSchema,
} from './order.schema';
import * as orderService from './order.service';

function userOf(req: Request): AuthUser {
  if (!req.user) throw new AppError(401, 'Authentication required');
  return req.user;
}

const idParam = (req: Request) => idParamsSchema.parse(req.params).id;

export const checkout: RequestHandler = async (req, res) => {
  const key = idempotencyKeySchema.parse(req.headers)['idempotency-key'];
  const input = checkoutSchema.parse(req.body);
  const { order, isNew } = await orderService.checkout(userOf(req), input, key);
  sendSuccess(
    res,
    { order },
    isNew
      ? { statusCode: 201, message: 'Order placed' }
      : { statusCode: 200, message: 'This order was already placed' },
  );
};

export const list: RequestHandler = async (req, res) => {
  const query = listOrdersSchema.parse(req.query);
  const { orders, total } = await orderService.listOrders(query, userOf(req));
  sendSuccess(res, { orders }, { meta: paginationMeta(query, total) });
};

export const get: RequestHandler = async (req, res) => {
  sendSuccess(res, { order: await orderService.getOrder(idParam(req), userOf(req)) });
};

export const updateStatus: RequestHandler = async (req, res) => {
  const input = updateStatusSchema.parse(req.body);
  const order = await orderService.updateStatus(idParam(req), input, userOf(req));
  sendSuccess(res, { order }, { message: 'Order updated' });
};

export const cancel: RequestHandler = async (req, res) => {
  const { reason } = cancelOrderSchema.parse(req.body ?? {});
  const order = await orderService.cancelOrder(idParam(req), reason, userOf(req));
  sendSuccess(res, { order }, { message: 'Order cancelled' });
};
