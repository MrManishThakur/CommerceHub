import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as cartController from './cart.controller';

export const cartRoutes = Router();
cartRoutes.use(authenticate, authorize('customer'));

cartRoutes.get('/', cartController.get);
cartRoutes.delete('/', cartController.clear);
cartRoutes.post('/items', cartController.addItem);
cartRoutes.patch('/items/:productId', cartController.updateItem);
cartRoutes.delete('/items/:productId', cartController.removeItem);
