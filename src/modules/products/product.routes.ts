import { Router } from 'express';
import { authenticate, authenticateOptional, authorize } from '../../middleware/auth';
import * as productController from './product.controller';

export const productRoutes = Router();
const canManage = [authenticate, authorize('admin', 'manager')];

productRoutes.get('/', authenticateOptional, productController.list);
productRoutes.get('/slug/:slug', authenticateOptional, productController.getBySlug);
productRoutes.get('/:id', authenticateOptional, productController.get);
productRoutes.post('/', canManage, productController.create);
productRoutes.patch('/:id', canManage, productController.update);
productRoutes.patch('/:id/status', canManage, productController.setStatus);
productRoutes.delete('/:id', canManage, productController.remove);
