import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as categoryController from './category.controller';

export const categoryRoutes = Router();
const canManage = [authenticate, authorize('admin', 'manager')];

categoryRoutes.get('/', categoryController.list);
categoryRoutes.get('/:id', categoryController.get);
categoryRoutes.post('/', canManage, categoryController.create);
categoryRoutes.patch('/:id', canManage, categoryController.update);
categoryRoutes.delete('/:id', canManage, categoryController.remove);
