import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as activityController from './activity.controller';

/** Read only: there is no route that changes or deletes a record. */
export const activityRoutes = Router();
activityRoutes.get('/', authenticate, authorize('admin'), activityController.list);
