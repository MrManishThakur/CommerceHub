import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as analyticsController from './analytics.controller';

/** The service leaves out all amounts of money for staff. */
export const analyticsRoutes = Router();
analyticsRoutes.use(authenticate, authorize('admin', 'manager', 'staff'));
analyticsRoutes.get('/summary', analyticsController.summary);
analyticsRoutes.get('/monthly-sales', analyticsController.monthlySales);
analyticsRoutes.get('/top-products', analyticsController.topProducts);
