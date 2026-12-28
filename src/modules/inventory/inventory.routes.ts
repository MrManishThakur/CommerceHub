import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as inventoryController from './inventory.controller';

export const inventoryRoutes = Router();
inventoryRoutes.use(authenticate, authorize('admin', 'manager', 'staff'));

// Must stay above /:productId, which would otherwise match "low-stock".
inventoryRoutes.get('/low-stock', inventoryController.lowStock);
inventoryRoutes.get('/:productId', inventoryController.get);
inventoryRoutes.patch('/:productId', inventoryController.updateSettings);
inventoryRoutes.post('/:productId/adjustments', inventoryController.adjust);
inventoryRoutes.get('/:productId/movements', inventoryController.movements);
