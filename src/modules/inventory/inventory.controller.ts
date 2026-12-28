import type { Request, RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import { paginationMeta, paginationSchema } from '../../utils/validation';
import {
  adjustStockSchema,
  inventorySettingsSchema,
  productIdParamsSchema,
} from './inventory.schema';
import * as inventoryService from './inventory.service';

const productIdParam = (req: Request) => productIdParamsSchema.parse(req.params).productId;

export const lowStock: RequestHandler = async (req, res) => {
  const page = paginationSchema.parse(req.query);
  const { items, total } = await inventoryService.listLowStock(page);
  sendSuccess(res, { items }, { meta: paginationMeta(page, total) });
};

export const get: RequestHandler = async (req, res) => {
  sendSuccess(res, { inventory: await inventoryService.getInventory(productIdParam(req)) });
};

export const updateSettings: RequestHandler = async (req, res) => {
  const { lowStockThreshold } = inventorySettingsSchema.parse(req.body);
  const inventory = await inventoryService.setLowStockThreshold(
    productIdParam(req),
    lowStockThreshold,
  );
  sendSuccess(res, { inventory }, { message: 'Inventory settings updated' });
};

export const adjust: RequestHandler = async (req, res) => {
  if (!req.user) throw new AppError(401, 'Authentication required');
  const input = adjustStockSchema.parse(req.body);
  const result = await inventoryService.adjustStock(productIdParam(req), input, req.user.id);
  sendSuccess(res, result, { statusCode: 201, message: 'Stock adjusted' });
};

export const movements: RequestHandler = async (req, res) => {
  const page = paginationSchema.parse(req.query);
  const result = await inventoryService.listMovements(productIdParam(req), page);
  sendSuccess(
    res,
    { movements: result.movements },
    { meta: paginationMeta(page, result.total) },
  );
};
