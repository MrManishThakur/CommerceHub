import type { Request, RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import type { AuthUser } from '../../utils/tokens';
import { idParamsSchema } from '../../utils/validation';
import { verifyPaymentSchema } from './payment.schema';
import * as paymentService from './payment.service';
import { retryRefund } from './refund.service';

function userOf(req: Request): AuthUser {
  if (!req.user) throw new AppError(401, 'Authentication required');
  return req.user;
}

const idParam = (req: Request) => idParamsSchema.parse(req.params).id;

export const start: RequestHandler = async (req, res) => {
  sendSuccess(res, await paymentService.startPayment(idParam(req), userOf(req)));
};

export const get: RequestHandler = async (req, res) => {
  sendSuccess(res, { payment: await paymentService.getPayment(idParam(req), userOf(req)) });
};

export const verify: RequestHandler = async (req, res) => {
  const input = verifyPaymentSchema.parse(req.body);
  const payment = await paymentService.verifyPayment(idParam(req), input, userOf(req));
  const message = payment.status === 'created' ? 'Payment is being processed' : 'Payment received';
  sendSuccess(res, { payment }, { message });
};

export const refund: RequestHandler = async (req, res) => {
  await retryRefund(idParam(req), userOf(req).id);
  const payment = await paymentService.getPayment(idParam(req), userOf(req));
  sendSuccess(res, { payment }, { message: 'Refund sent' });
};

export const webhook: RequestHandler = async (req, res) => {
  const body: unknown = req.body;
  const signature = req.get('x-razorpay-signature');
  if (!Buffer.isBuffer(body) || !signature) throw new AppError(400, 'Invalid webhook signature');
  await paymentService.handleWebhook(body, signature, req.get('x-razorpay-event-id'));
  sendSuccess(res, null);
};
