import { raw, Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as paymentController from './payment.controller';

/** Mounted at /orders/:id/payment. */
export const paymentRoutes = Router({ mergeParams: true });
paymentRoutes.use(authenticate);
paymentRoutes.get('/', paymentController.get);
paymentRoutes.post('/', authorize('customer'), paymentController.start);
paymentRoutes.post('/verify', authorize('customer'), paymentController.verify);
paymentRoutes.post('/refund', authorize('admin', 'manager'), paymentController.refund);

/** No login: Razorpay proves itself with a signature over the raw body. */
export const webhookRoutes = Router();
webhookRoutes.post('/razorpay', raw({ type: () => true, limit: '1mb' }), paymentController.webhook);
