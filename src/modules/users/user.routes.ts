import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import * as userController from './user.controller';

export const userRoutes = Router();

userRoutes.use(authenticate, authorize('admin'));
userRoutes.get('/', userController.list);
userRoutes.get('/:id', userController.get);
userRoutes.post('/', userController.createStaff);
userRoutes.patch('/:id', userController.update);
