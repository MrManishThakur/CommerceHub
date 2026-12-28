import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { idParamsSchema } from '../../utils/validation';
import { createCategorySchema, updateCategorySchema } from './category.schema';
import * as categoryService from './category.service';

export const list: RequestHandler = async (_req, res) => {
  sendSuccess(res, { categories: await categoryService.getCategoryTree() });
};

export const get: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  sendSuccess(res, { category: await categoryService.getCategory(id) });
};

export const create: RequestHandler = async (req, res) => {
  const category = await categoryService.createCategory(createCategorySchema.parse(req.body));
  sendSuccess(res, { category }, { statusCode: 201, message: 'Category created' });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  const category = await categoryService.updateCategory(id, updateCategorySchema.parse(req.body));
  sendSuccess(res, { category }, { message: 'Category updated' });
};

export const remove: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  await categoryService.deleteCategory(id);
  sendSuccess(res, null, { message: 'Category deleted' });
};
