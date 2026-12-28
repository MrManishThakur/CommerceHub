import type { RequestHandler } from 'express';
import type { Role } from '../modules/users/user.model';
import { AppError } from '../utils/app-error';
import { verifyAccessToken } from '../utils/tokens';

/** Who are you? Answers 401 when the access token is missing or not valid. */
export const authenticate: RequestHandler = (req, _res, next) => {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const user = token ? verifyAccessToken(token) : null;
  if (!user) throw new AppError(401, 'Invalid or expired access token');
  req.user = user;
  next();
};

/** For public routes that show more to staff. A bad token is still an error, not a guest. */
export const authenticateOptional: RequestHandler = (req, res, next) => {
  if (req.headers.authorization === undefined) next();
  else authenticate(req, res, next);
};

/** Are you allowed? Answers 403. Always use it after `authenticate`. */
export function authorize(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new AppError(401, 'Authentication required');
    if (!roles.includes(req.user.role)) {
      throw new AppError(403, 'You do not have permission to do this');
    }
    next();
  };
}
