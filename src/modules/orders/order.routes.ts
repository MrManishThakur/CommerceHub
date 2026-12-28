import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as orderController from './order.controller';

export const orderRoutes = Router();
orderRoutes.use(authenticate);

// Customers see only their own orders. The service adds that filter to every query.
orderRoutes.get('/', orderController.list);
orderRoutes.get('/:id', orderController.get);
orderRoutes.post('/', authorize('customer'), orderController.checkout);
orderRoutes.patch(
  '/:id/status',
  authorize('admin', 'manager', 'staff'),
  orderController.updateStatus,
);
orderRoutes.post(
  '/:id/cancel',
  authorize('admin', 'manager', 'customer'),
  orderController.cancel,
);
