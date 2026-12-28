import type { Request, RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import { addItemSchema, cartItemParamsSchema, updateItemSchema } from './cart.schema';
import * as cartService from './cart.service';

/** The cart always belongs to the customer in the verified token. */
function customerIdOf(req: Request): string {
  if (!req.user) throw new AppError(401, 'Authentication required');
  return req.user.id;
}

const productIdParam = (req: Request) => cartItemParamsSchema.parse(req.params).productId;

export const get: RequestHandler = async (req, res) => {
  sendSuccess(res, { cart: await cartService.getCart(customerIdOf(req)) });
};

export const addItem: RequestHandler = async (req, res) => {
  const { productId, quantity } = addItemSchema.parse(req.body);
  const cart = await cartService.addItem(customerIdOf(req), productId, quantity);
  sendSuccess(res, { cart }, { message: 'Added to cart' });
};

export const updateItem: RequestHandler = async (req, res) => {
  const { quantity } = updateItemSchema.parse(req.body);
  const cart = await cartService.updateItem(customerIdOf(req), productIdParam(req), quantity);
  sendSuccess(res, { cart }, { message: 'Cart updated' });
};

export const removeItem: RequestHandler = async (req, res) => {
  const cart = await cartService.removeItem(customerIdOf(req), productIdParam(req));
  sendSuccess(res, { cart }, { message: 'Removed from cart' });
};

export const clear: RequestHandler = async (req, res) => {
  const cart = await cartService.clearCart(customerIdOf(req));
  sendSuccess(res, { cart }, { message: 'Cart cleared' });
};
