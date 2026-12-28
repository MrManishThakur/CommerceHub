import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { AppError } from '../../utils/app-error';
import { idParamsSchema, paginationMeta } from '../../utils/validation';
import { createStaffSchema, listUsersSchema, updateUserSchema } from './user.schema';
import * as userService from './user.service';

export const createStaff: RequestHandler = async (req, res) => {
  const { role, ...input } = createStaffSchema.parse(req.body);
  const user = await userService.createUser(input, role);
  sendSuccess(res, { user }, { statusCode: 201, message: 'User created' });
};

export const list: RequestHandler = async (req, res) => {
  const query = listUsersSchema.parse(req.query);
  const { users, total } = await userService.listUsers(query);
  sendSuccess(res, { users }, { meta: paginationMeta(query, total) });
};

export const get: RequestHandler = async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  sendSuccess(res, { user: await userService.getUser(id) });
};

export const update: RequestHandler = async (req, res) => {
  if (!req.user) throw new AppError(401, 'Authentication required');
  const { id } = idParamsSchema.parse(req.params);
  const user = await userService.updateUser(id, updateUserSchema.parse(req.body), req.user.id);
  sendSuccess(res, { user }, { message: 'User updated' });
};
