import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '#app/modules/auth/access-token';
import { activeSession } from '#app/modules/auth/session.service';
import User from '#app/modules/users/user.model';
import { HttpError } from '#app/shared/http-error';

export const authenticatedUser = (req: Request) => {
  if (!req.user) throw new HttpError(401, 'Authentication required');
  return req.user;
};

export const authenticatedSessionId = (req: Request) => {
  if (!req.authSessionId) throw new HttpError(401, 'Authentication required');
  return req.authSessionId;
};

export const protectedRoute = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.get('Authorization');
  const token = authHeader?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return res.status(401).json({ message: 'No token provided' });

  const claims = verifyAccessToken(token);
  if (!claims || !(await activeSession(claims.userId, claims.sessionId))) {
    return res.status(403).json({ message: 'Invalid token' });
  }

  const user = await User.findById(claims.userId).select('-hashedPassword');
  if (!user) return res.status(404).json({ message: 'User not found' });

  req.user = user;
  req.authSessionId = claims.sessionId;
  next();
};
