import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/api-response';
import { getHealth } from './health.service';

/** Is the process running? Does not check the database. */
export const live: RequestHandler = (_req, res) => {
  sendSuccess(res, { status: 'ok' });
};

/** Can we serve real traffic? Express 5 forwards a rejected promise to the error handler. */
export const health: RequestHandler = async (_req, res) => {
  sendSuccess(res, await getHealth());
};
