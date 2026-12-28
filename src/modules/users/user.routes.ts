import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import { createStaff } from './user.controller';

export const userRoutes = Router();

userRoutes.use(authenticate, authorize('admin'));
userRoutes.post('/', createStaff);
