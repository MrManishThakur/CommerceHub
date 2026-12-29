import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { paginationMeta } from '../../utils/validation';
import { listActivitiesSchema } from './activity.schema';
import { listActivities } from './activity.service';

export const list: RequestHandler = async (req, res) => {
  const query = listActivitiesSchema.parse(req.query);
  const { activities, total } = await listActivities(query);
  sendSuccess(res, { activities }, { meta: paginationMeta(query, total) });
};
