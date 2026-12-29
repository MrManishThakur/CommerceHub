import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { docsRoutes } from './docs/docs.routes';
import { errorHandler } from './middleware/error-handler';
import { notFound } from './middleware/not-found';
import { createApiLimiter } from './middleware/rate-limit';
import { requestLogger } from './middleware/request-logger';
import { activityRoutes } from './modules/activity-logs/activity.routes';
import { analyticsRoutes } from './modules/analytics/analytics.routes';
import { createAuthRoutes } from './modules/auth/auth.routes';
import { cartRoutes } from './modules/cart/cart.routes';
import { categoryRoutes } from './modules/categories/category.routes';
import { customerRoutes } from './modules/customers/customer.routes';
import { healthRoutes } from './modules/health/health.routes';
import { inventoryRoutes } from './modules/inventory/inventory.routes';
import { orderRoutes } from './modules/orders/order.routes';
import { paymentRoutes, webhookRoutes } from './modules/payments/payment.routes';
import { productRoutes } from './modules/products/product.routes';
import { userRoutes } from './modules/users/user.routes';

/** Builds the app without opening a port or a database connection. */
export function createApp(): Express {
  const app = express();

  // Order matters: log first so that every later failure is recorded.
  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGINS, credentials: true }));
  // Before the JSON parser: the webhook signature covers the exact bytes received.
  app.use('/api/v1/webhooks', webhookRoutes);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api/v1/health', healthRoutes);
  app.use('/api-docs', docsRoutes);
  app.use('/api/v1', createApiLimiter()); // after webhooks and health checks, which must get through
  app.use('/api/v1/auth', createAuthRoutes());
  app.use('/api/v1/users', userRoutes);
  app.use('/api/v1/customers', customerRoutes);
  app.use('/api/v1/categories', categoryRoutes);
  app.use('/api/v1/products', productRoutes);
  app.use('/api/v1/inventory', inventoryRoutes);
  app.use('/api/v1/cart', cartRoutes);
  app.use('/api/v1/orders/:id/payment', paymentRoutes);
  app.use('/api/v1/orders', orderRoutes);
  app.use('/api/v1/analytics', analyticsRoutes);
  app.use('/api/v1/activity-logs', activityRoutes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
