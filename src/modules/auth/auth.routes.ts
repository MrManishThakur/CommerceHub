import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { createAuthLimiter, createLoginLimiter, createResetLimiter } from '../../middleware/rate-limit';
import * as authController from './auth.controller';

/** A function, so each app (and each test) starts with its own rate-limit counters. */
export function createAuthRoutes(): Router {
  const router = Router();
  const authLimiter = createAuthLimiter();

  router.post('/register', authLimiter, authController.register);
  router.post('/login', authLimiter, createLoginLimiter(), authController.login);
  router.post('/refresh', authController.refresh);
  router.post('/logout', authController.logout);
  router.get('/me', authenticate, authController.me);
  router.post('/forgot-password', authLimiter, createResetLimiter(), authController.forgotPassword);
  router.post('/reset-password', authLimiter, authController.resetPassword);
  return router;
}
