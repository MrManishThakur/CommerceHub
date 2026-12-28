import { Router } from 'express';
import { health, live } from './health.controller';

export const healthRoutes = Router();

healthRoutes.get('/', health);
healthRoutes.get('/live', live);
