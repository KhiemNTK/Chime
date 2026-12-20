import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '#app/modules/users/user.model';
import { HttpError } from '#app/shared/http-error';

export const authenticatedUser = (req: Request) => {
  if (!req.user) throw new HttpError(401, 'Authentication required');
  return req.user;
};

export const protectedRoute = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.get('Authorization');
  const token = authHeader?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return res.status(401).json({ message: 'No token provided' });

  const secret = process.env.ACCESS_TOKEN_SECRET;
  if (!secret) return next(new Error('ACCESS_TOKEN_SECRET is not configured'));

  let claims;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      return res.status(403).json({ message: 'Invalid token' });
    }
    return next(error);
  }

  if (typeof claims === 'string' || !mongoose.isObjectIdOrHexString(claims.userId)) {
    return res.status(403).json({ message: 'Invalid token' });
  }

  const user = await User.findById(claims.userId).select('-hashedPassword');
  if (!user) return res.status(404).json({ message: 'User not found' });

  req.user = user;
  next();
};
