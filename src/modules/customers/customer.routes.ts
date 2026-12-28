import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as customerController from './customer.controller';

export const customerRoutes = Router();
customerRoutes.use(authenticate);

// The customer's own data. Registered first, so "me" is never read as an :id.
const me = Router();
me.use(authorize('customer'));
me.get('/', customerController.getMe);
me.patch('/', customerController.updateMe);
me.post('/addresses', customerController.addAddress);
me.put('/addresses/:addressId', customerController.replaceAddress);
me.delete('/addresses/:addressId', customerController.removeAddress);
me.put('/default-address', customerController.setDefaultAddress);
customerRoutes.use('/me', me);

const canManage = authorize('admin', 'manager');
customerRoutes.get('/', canManage, customerController.list);
customerRoutes.get('/:id', canManage, customerController.get);
customerRoutes.post('/', canManage, customerController.create);
customerRoutes.patch('/:id', canManage, customerController.update);
customerRoutes.delete('/:id', authorize('admin'), customerController.remove);
