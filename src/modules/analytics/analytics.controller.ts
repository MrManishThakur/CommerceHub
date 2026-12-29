import type { RequestHandler } from 'express';
import { currentUser } from '../../middleware/auth';
import { sendSuccess } from '../../utils/api-response';
import { monthlySalesSchema, summarySchema, topProductsSchema } from './analytics.schema';
import * as analyticsService from './analytics.service';

export const summary: RequestHandler = async (req, res) => {
  const range = summarySchema.parse(req.query);
  sendSuccess(res, await analyticsService.getSummary(range, currentUser(req)));
};

export const monthlySales: RequestHandler = async (req, res) => {
  const range = monthlySalesSchema.parse(req.query);
  sendSuccess(res, await analyticsService.getMonthlySales(range, currentUser(req)));
};

export const topProducts: RequestHandler = async (req, res) => {
  const query = topProductsSchema.parse(req.query);
  sendSuccess(res, await analyticsService.getTopProducts(query, currentUser(req)));
};
