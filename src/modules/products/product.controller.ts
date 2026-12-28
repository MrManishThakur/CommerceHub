import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { idParamsSchema, paginationMeta } from '../../utils/validation';
import {
  createProductSchema,
  listProductsSchema,
  productSlugParamsSchema,
  productStatusSchema,
  updateProductSchema,
} from './product.schema';
import * as productService from './product.service';

export const list: RequestHandler = async (req, res) => {
  const query = listProductsSchema.parse(req.query);
  const { products, total } = await productService.listProducts(query, req.user);
  sendSuccess(res, { products }, { meta: paginationMeta(query, total) });
};

export const get: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  sendSuccess(res, { product: await productService.getProduct(id, req.user) });
};

export const getBySlug: RequestHandler = async (req, res) => {
  const { slug } = productSlugParamsSchema.parse(req.params);
  sendSuccess(res, { product: await productService.getProductBySlug(slug, req.user) });
};

export const create: RequestHandler = async (req, res) => {
  const product = await productService.createProduct(createProductSchema.parse(req.body));
  sendSuccess(res, { product }, { statusCode: 201, message: 'Product created' });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  const product = await productService.updateProduct(id, updateProductSchema.parse(req.body));
  sendSuccess(res, { product }, { message: 'Product updated' });
};

export const setStatus: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  const { isActive } = productStatusSchema.parse(req.body);
  const product = await productService.setProductStatus(id, isActive);
  sendSuccess(res, { product }, { message: isActive ? 'Product activated' : 'Product deactivated' });
};

export const remove: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  await productService.deleteProduct(id);
  sendSuccess(res, null, { message: 'Product deleted' });
};
