import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { createStaffSchema } from './user.schema';
import { createUser } from './user.service';

export const createStaff: RequestHandler = async (req, res) => {
  const { role, ...input } = createStaffSchema.parse(req.body);
  const user = await createUser(input, role);
  sendSuccess(res, { user }, { statusCode: 201, message: 'User created' });
};
